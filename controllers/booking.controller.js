import Booking from "../model/booking.model.js";
import TestBooking from "../model/testBooking.model.js";
import LabTestPricing from "../model/labTestPricing.model.js";
import TestService from "../model/testService.model.js";
import { createNotification } from "./notification.controller.js";
import { sendNotificationToUser, sendNotificationToAdmins } from "../services/notificationService.js";
import { fileURLToPath } from "url";
import path from "path";
import fs from "fs";
import { rewardLabForFirstCompletedBooking } from "../services/bookingRewardService.js";
import Razorpay from "razorpay";

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

// Create Razorpay Order
export const createRazorpayOrder = async (req, res) => {
  try {
    const { amount } = req.body; // amount in rupees
    if (!amount || amount <= 0) {
      return res.status(400).json({ success: false, message: "Invalid amount" });
    }
    const order = await razorpay.orders.create({
      amount: Math.round(amount * 100), // paise
      currency: "INR",
      receipt: `receipt_${Date.now()}`,
    });
    res.status(200).json({ success: true, data: order });
  } catch (error) {
    console.error("CREATE_RAZORPAY_ORDER_ERROR:", error);
    res.status(500).json({ success: false, message: "Failed to create payment order" });
  }
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Convert absolute multer path to relative URL path (uploads/xxx/file.ext)
const toRelativePath = (absolutePath) => {
  if (!absolutePath) return "";
  const normalized = absolutePath.replace(/\\/g, "/");
  const idx = normalized.indexOf("/uploads/");
  return idx !== -1 ? normalized.slice(idx + 1) : normalized.replace(/^\/+/, "");
};

// 1. Create a New Booking
export const createBooking = async (req, res) => {
  try {
    let { registration, tests, scheduledDate, scheduleTime, sampleCollectionType, address, paymentMethod, paymentStatus, razorpayPaymentId, notes, couponCode, bookingFor, contactName, contactNumber, useWalletCoins } = req.body;
    const patientId = req.user.id; // From Token
    
    // Process prescription file path if uploaded
    let prescription = "";
    if (req.file) {
      prescription = req.file.path.replace(/\\/g, "/");
    }

    // Handle form-data where tests might be stringified or sent as tests[0], tests[1]
    if (!tests || (Array.isArray(tests) && tests.length === 0)) {
      tests = [];
      Object.keys(req.body).forEach(key => {
        if (key.startsWith('tests[')) {
          tests.push(req.body[key]);
        }
      });
    }

    if (typeof tests === 'string') {
      try {
        tests = JSON.parse(tests);
      } catch (e) {
        tests = [tests];
      }
    }

    if (!patientId || !registration || !tests || tests.length === 0) {
      return res.status(400).json({ success: false, message: "Missing required fields" });
    }

    // Calculate total pricing based on lab-specific pricings
    let totalMrp = 0;
    let finalAmount = 0;
    const testItems = [];

    for (const testId of tests) {
      // First try to get lab-specific pricing
      let pricing = await LabTestPricing.findOne({ registration, test: testId });
      
      let basePrice = 0;
      let offPrice = 0;

      if (pricing) {
        basePrice = Number(pricing.price || 0);
        offPrice = Number(pricing.discountPrice || basePrice);
      } else {
        // Fallback: Get global test price if lab hasn't set custom price
        const globalTest = await TestService.findById(testId);
        if (globalTest) {
          basePrice = Number(globalTest.mrp || 0);
          offPrice = Number(globalTest.price || basePrice);
        }
      }

      if (basePrice > 0 || offPrice > 0) {
        totalMrp += basePrice;
        finalAmount += offPrice;
        testItems.push({
          test: testId,
          mrp: basePrice,
          price: offPrice,
        });
      }
    }

    let appliedCouponCode = "";
    let validAdminDiscount = 0;

    if (couponCode) {
      const Offer = (await import("../model/offer.model.js")).default;
      const offer = await Offer.findOne({
        couponCode: { $regex: new RegExp("^" + couponCode + "$", "i") },
        status: true
      });

      if (!offer) {
        return res.status(400).json({ success: false, message: "Invalid or inactive coupon code" });
      }

      // Expiry check
      const now = new Date();
      if (offer.validFrom && now < new Date(offer.validFrom)) {
        return res.status(400).json({ success: false, message: "This coupon is not valid yet" });
      }
      if (offer.validTo && now > new Date(offer.validTo)) {
        return res.status(400).json({ success: false, message: "This coupon has expired" });
      }

      // Lab specificity
      if (offer.labId && offer.labId.toString() !== registration.toString()) {
        return res.status(400).json({ success: false, message: "This coupon is not valid for the selected lab" });
      }

      // One-Time Use check
      const previousBooking = await Booking.findOne({
        patient: patientId,
        couponCode: { $regex: new RegExp("^" + couponCode + "$", "i") },
        status: { $ne: "Cancelled" }
      });

      if (previousBooking) {
        return res.status(400).json({ success: false, message: "You have already used this coupon" });
      }

      // Calculate discount
      let discountValue = 0;
      if (offer.discountPercent && offer.discountPercent > 0) {
        discountValue = (finalAmount * offer.discountPercent) / 100;
      } else if (offer.discountAmount && offer.discountAmount > 0) {
        discountValue = offer.discountAmount;
      }

      finalAmount = Math.max(0, finalAmount - discountValue);
      appliedCouponCode = offer.couponCode;

      // Track if it's admin sponsored
      if (!offer.labId) {
        validAdminDiscount = discountValue;
      }
    }

    // Wallet Coins Deduction (min order 500 requirement)
    let coinsUsed = 0;
    const shouldApplyWallet = useWalletCoins === true || useWalletCoins === "true" || useWalletCoins === 1 || useWalletCoins === "1";
    if (shouldApplyWallet) {
      if (finalAmount < 500) {
        return res.status(400).json({
          success: false,
          message: "Minimum order amount of ₹500 is required to use wallet coins."
        });
      }
      const Patient = (await import("../model/patient/patient.model.js")).default;
      const patientDoc = await Patient.findById(patientId);
      if (patientDoc && (patientDoc.walletBalance || 0) > 0) {
        coinsUsed = Math.min(patientDoc.walletBalance, finalAmount);
        finalAmount = Math.max(0, finalAmount - coinsUsed);
      }
    }

    // Check if it's the first booking before saving
    const oldBookingCount = await Booking.countDocuments({ patient: patientId, status: { $ne: "Cancelled" } });
    const TestBookingModel = (await import("../model/testBooking.model.js")).default;
    const newBookingCount = await TestBookingModel.countDocuments({ patientId, bookingStatus: { $ne: "Cancelled" } });
    const isFirstBooking = (oldBookingCount + newBookingCount) === 0;

    const newBooking = new Booking({
      patient: patientId,
      registration,
      tests: testItems,
      totalMrp,
      totalDiscount: totalMrp - finalAmount,
      finalAmount,
      scheduledDate,
      scheduleTime,
      prescription,
      sampleCollectionType,
      address,
      paymentMethod,
      paymentStatus: paymentStatus || (paymentMethod === 'Online' && razorpayPaymentId ? 'Paid' : 'Pending'),
      razorpayPaymentId: razorpayPaymentId || '',
      notes,
      bookingFor: bookingFor || "Myself",
      contactName: contactName || "",
      contactNumber: contactNumber || "",
      couponCode: appliedCouponCode,
      adminDiscountAmount: validAdminDiscount,
      walletCoinsUsed: coinsUsed,
      cashbackEarned: isFirstBooking ? 100 : 0,
    });

    await newBooking.save();

    // Deduct wallet coins if used
    if (coinsUsed > 0) {
      const Patient = (await import("../model/patient/patient.model.js")).default;
      await Patient.findByIdAndUpdate(patientId, { $inc: { walletBalance: -coinsUsed } });

      const Transaction = (await import("../model/transaction.model.js")).default;
      await new Transaction({
        userId: patientId,
        userType: 'Patient',
        amount: coinsUsed,
        type: 'debit',
        status: 'success',
        description: `Used ${coinsUsed} Labo Coins for Booking`,
        relatedBooking: newBooking._id,
      }).save();
    }

    // Handle First Booking Wallet Credit
    if (isFirstBooking) {
      const Patient = (await import("../model/patient/patient.model.js")).default;
      await Patient.findByIdAndUpdate(patientId, { $inc: { walletBalance: 100 } });
      
      const Transaction = (await import("../model/transaction.model.js")).default;
      await new Transaction({
        userId: patientId,
        userType: 'Patient',
        amount: 100,
        type: 'credit',
        status: 'success',
        description: 'Cashback for First Booking',
        relatedBooking: newBooking._id,
      }).save();
    }

    // Create Transaction Record for Patient App
    try {
      const Transaction = (await import("../model/transaction.model.js")).default;
      const transactionData = {
        userId: patientId,
        userType: 'Patient',
        relatedBooking: newBooking._id,
        amount: finalAmount,
        type: 'debit',
        paymentMode: paymentMode || "Cash on Collection",
        status: paymentMode === "Online" ? "success" : "pending",
        description: `Payment for Test Booking (Date: ${scheduledDate})`
      };
      await Transaction.create(transactionData);
    } catch (txErr) {
      console.error("Failed to create transaction record:", txErr);
    }

    // Get lab details for notification
    const Registration = (await import("../model/registration.model.js")).default;
    const lab = await Registration.findById(registration);
    const Patient = (await import("../model/patient/patient.model.js")).default;
    const patient = await Patient.findById(patientId);

    // Get test names
    const testNames = testItems.map(t => {
      const found = testItems.find(i => i.test.toString() === t.test.toString());
      return found?.title || '';
    });
    const populatedTests = await (await import('../model/testService.model.js')).default
      .find({ _id: { $in: tests } }).select('title');
    const testTitles = populatedTests.map((t, i) => `${i + 1}. ${t.title}`).join(', ');

    // Prepare notification data
    const notificationData = {
      type: 'new_booking',
      bookingId: newBooking._id.toString(),
      patientName: patient?.name || 'Unknown Patient',
      patientPhone: patient?.mobile || patient?.phone || 'N/A',
      labName: lab?.labName || 'Unknown Lab',
      testNames: testTitles,
      testCount: String(tests.length),
      amount: String(newBooking.finalAmount),
      scheduledDate: scheduledDate || '',
      sampleCollectionType: sampleCollectionType || '',
      paymentMethod: paymentMethod || '',
      timestamp: new Date().toISOString()
    };

    // Send notification to Lab
    if (lab && lab._id) {
      await sendNotificationToUser(
        lab._id.toString(),
        '🔔 New Booking Received!',
        `Patient: ${patient?.name || 'Patient'} | Tests: ${testTitles} | Amount: ₹${newBooking.finalAmount} | Date: ${scheduledDate}`,
        notificationData,
        'pathology'
      ).catch(err => console.error('Error sending lab notification:', err));
    }

    // Send notification to all Admins
    await sendNotificationToAdmins(
      '🔔 New Booking Created',
      `Lab: ${lab?.labName || 'Lab'} | Patient: ${patient?.name || 'Unknown'} | Tests: ${testTitles} | Amount: ₹${newBooking.finalAmount}`,
      notificationData
    ).catch(err => console.error('Error sending admin notification:', err));

    // Auto notification — fire and forget
    createNotification(
      "New Direct Booking",
      `A new test booking has been placed.`,
      "booking",
      "/dashboard/bookings",
      newBooking._id
    ).catch(() => {});

    res.status(201).json({
      success: true,
      message: isFirstBooking 
          ? "Booking created! You received ₹100 cashback in your wallet for your first booking." 
          : "Booking created successfully",
      cashbackEarned: isFirstBooking ? 100 : 0,
      data: newBooking,
    });
  } catch (error) {
    console.error("CREATE_BOOKING_ERROR:", error);
    res.status(500).json({ success: false, message: "Booking creation failed: " + error.message });
  }
};

// 2. Get All Bookings (Booking + TestBooking merged)
export const getAllBookings = async (req, res) => {
  try {
    const { status, search, page = 1, limit = 10 } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    // ── Build filters ──────────────────────────────────────────
    const oldFilter = {};
    const newFilter = {};

    if (status) {
      oldFilter.status = status;
      newFilter.bookingStatus = status;
    }

    const { today, date, created_today } = req.query;

    // Get Today's Date in YYYY-MM-DD format (Local Server Time)
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
      now.getDate()
    ).padStart(2, "0")}`;

    // 1. Filter by Appointment/Scheduled Date
    let filterDate = date;
    if (today === "true") {
      filterDate = todayStr;
    }

    if (filterDate) {
      const startOfDay = new Date(filterDate);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(filterDate);
      endOfDay.setHours(23, 59, 59, 999);

      oldFilter.scheduledDate = { $gte: startOfDay, $lte: endOfDay };
      newFilter.bookingDate = filterDate;
    }

    // 2. Filter by Creation Date
    if (created_today === "true") {
      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);
      const endOfToday = new Date();
      endOfToday.setHours(23, 59, 59, 999);

      oldFilter.createdAt = { $gte: startOfToday, $lte: endOfToday };
      newFilter.createdAt = { $gte: startOfToday, $lte: endOfToday };
    }

    // ── Fetch both collections in parallel ─────────────────────
    const [oldBookings, newBookings] = await Promise.all([
      Booking.find(oldFilter)
        .populate("patient", "name mobile email")
        .populate("registration", "labName city phone paymentQr upiId")
        .populate("tests.test", "title test_code")
        .sort({ createdAt: -1 }),

      TestBooking.find(newFilter)
        .populate("patientId", "name mobile email")
        .populate("labId", "labName city phone paymentQr upiId")
        .populate({
          path: "labTestPricingId",
          populate: { path: "test", select: "title test_code" },
        })
        .populate("slotId", "date startTime endTime")
        .sort({ createdAt: -1 }),
    ]);

    // ── Normalize old Booking records ──────────────────────────
    const normalizedOld = oldBookings.map((b) => ({
      _id: b._id,
      source: "direct",
      bookingId: b._id.toString().slice(-8).toUpperCase(),
      patient: {
        name: b.patient?.name || "N/A",
        mobile: b.patient?.phone || b.patient?.mobile || "—",
        email: b.patient?.email || "—",
      },
      lab: {
        name: b.registration?.labName || "N/A",
        city: b.registration?.city || "—",
      },
      testName: b.tests?.map((t) => t.test?.title).filter(Boolean).map((title, i) => `${i + 1}. ${title}`).join(", ") || "—",
      testCount: b.tests?.length || 0,
      bookingDate: b.scheduledDate || b.bookingDate,
      slotTime: null,
      amount: b.finalAmount || 0,
      totalMrp: b.totalMrp || 0,
      totalDiscount: b.totalDiscount || 0,
      walletCoinsUsed: b.walletCoinsUsed || 0,
      couponCode: b.couponCode || "",
      adminDiscountAmount: b.adminDiscountAmount || 0,
      paymentStatus: b.paymentStatus,
      paymentMode: b.paymentMethod,
      status: b.status,
      reportFile: b.reportFile || "",
      reportStatus: b.reportFile ? "Uploaded" : "Pending",
      createdAt: b.createdAt,
    }));

    // ── Normalize new TestBooking records ──────────────────────
    const normalizedNew = newBookings.map((b) => ({
      _id: b._id,
      source: "app",
      bookingId: b.bookingId || b._id.toString().slice(-8).toUpperCase(),
      patient: {
        name: b.patientId?.name || "N/A",
        mobile: b.patientId?.mobile || "—",
        email: b.patientId?.email || "—",
      },
      lab: {
        name: b.labId?.labName || "N/A",
        city: b.labId?.city || "—",
      },
      testName: b.labTestPricingId?.test?.title || "—",
      testCount: 1,
      bookingDate: b.bookingDate,
      slotTime: b.slotId ? `${b.slotId.startTime} - ${b.slotId.endTime}` : null,
      amount: b.amount || 0,
      totalMrp: b.baseAmount || b.amount || 0,
      totalDiscount: b.totalDiscount || 0,
      walletCoinsUsed: b.walletCoinsUsed || 0,
      couponCode: b.couponCode || "",
      adminDiscountAmount: b.adminDiscountAmount || 0,
      paymentStatus: b.paymentStatus,
      paymentMode: b.paymentMode,
      status: b.bookingStatus,
      reportFile: b.reportFile || "",
      reportStatus: b.reportStatus,
      createdAt: b.createdAt,
    }));

    // ── Merge & sort by createdAt desc ─────────────────────────
    let merged = [...normalizedOld, ...normalizedNew].sort(
      (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
    );

    // ── Search filter (client-friendly, on merged data) ────────
    if (search) {
      const q = search.toLowerCase();
      merged = merged.filter(
        (b) =>
          b.patient.name.toLowerCase().includes(q) ||
          b.patient.mobile.includes(q) ||
          b.lab.name.toLowerCase().includes(q) ||
          b.bookingId.toLowerCase().includes(q) ||
          b.testName.toLowerCase().includes(q)
      );
    }

    const total = merged.length;
    const paginated = merged.slice(skip, skip + parseInt(limit));

    res.status(200).json({
      success: true,
      count: total,
      page: parseInt(page),
      totalPages: Math.ceil(total / parseInt(limit)),
      data: paginated,
    });
  } catch (error) {
    console.error("GET_ALL_BOOKINGS_ERROR:", error);
    res.status(500).json({ success: false, message: "Failed to fetch bookings: " + error.message });
  }
};

// 3. Get Single Booking Detail
export const getBookingById = async (req, res) => {
  try {
    const booking = await Booking.findById(req.params.id)
      .populate("patient")
      .populate("registration")
      .populate("tests.test");

    if (!booking) {
      return res.status(404).json({ success: false, message: "Booking not found" });
    }

    // Permission Check: only if patient is populated and req.user exists
    if (req.user && req.user.id && booking.patient && booking.patient._id.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: "Unauthorized: You can only view your own bookings." });
    }

    res.status(200).json({ success: true, data: booking });
  } catch (error) {
    console.error("GET_BOOKING_ERROR:", error);
    res.status(500).json({ success: false, message: "Failed to fetch booking detail: " + error.message });
  }
};

// 4. Update Booking (Status, Payment, Schedule, etc.)
export const updateBookingStatus = async (req, res) => {
  try {
    const { status, paymentStatus, scheduledDate, notes } = req.body;
    const updateData = {};

    if (status !== undefined) updateData.status = status;
    if (paymentStatus !== undefined) updateData.paymentStatus = paymentStatus;
    if (scheduledDate !== undefined) updateData.scheduledDate = scheduledDate;
    if (notes !== undefined) updateData.notes = notes;

    let isAppBooking = false;
    let booking = await Booking.findById(req.params.id);
    if (!booking) {
      booking = await TestBooking.findById(req.params.id);
      isAppBooking = true;
    }
    if (!booking) {
      return res.status(404).json({ success: false, message: "Booking not found" });
    }

    const oldStatus = isAppBooking ? booking.bookingStatus : booking.status;

    if (isAppBooking) {
      if (status !== undefined) booking.bookingStatus = status;
      if (paymentStatus !== undefined) booking.paymentStatus = paymentStatus;
    } else {
      if (status !== undefined) booking.status = status;
      if (paymentStatus !== undefined) booking.paymentStatus = paymentStatus;
      if (scheduledDate !== undefined) booking.scheduledDate = scheduledDate;
      if (notes !== undefined) booking.notes = notes;
    }

    // Wallet Logic: If marked as Completed for the first time, credit the lab's wallet
    const labId = isAppBooking ? booking.labId : booking.registration;
    const patientId = isAppBooking ? booking.patientId : booking.patient;

    if (status === "Completed" && oldStatus !== "Completed") {
      if (booking.adminDiscountAmount > 0 && labId) {
        const Registration = (await import("../model/registration.model.js")).default;
        const lab = await Registration.findById(labId);
        if (lab) {
           lab.walletBalance = (lab.walletBalance || 0) + booking.adminDiscountAmount;
           await lab.save();

           const WalletTransaction = (await import("../model/walletTransaction.model.js")).default;
           await WalletTransaction.create({
              labId: labId,
              amount: booking.adminDiscountAmount,
              type: "credit",
              description: `Admin Coupon Refund for Booking`,
              relatedBookingId: booking._id
           });
        }
      }

      // Lab Reward: 100 Points to Lab on Patient's First Completed Booking
      if (labId && patientId) {
        rewardLabForFirstCompletedBooking({
          bookingId: booking._id,
          labId: labId,
          patientId: patientId
        }).catch(err => console.error("Error rewarding lab on admin booking completion:", err));
      }
    }

    await booking.save();

    if (!booking) {
      return res.status(404).json({ success: false, message: "Booking not found" });
    }

    if (booking.patient) {
      const patientId = booking.patient.toString();
      const title = 'Booking Status Updated';
      const message = `Your booking status has been updated to ${booking.status}.`;
      
      import("../model/patientNotification.model.js").then(({ default: PatientNotification }) => {
        PatientNotification.create({
          patientId: patientId,
          title: title,
          message: message,
          type: 'booking_status',
          relatedBookingId: booking._id
        }).catch(err => console.error('Error saving DB notification:', err));
      }).catch(err => {});

      sendNotificationToUser(
        patientId,
        title,
        message,
        { type: 'status_update', bookingId: booking._id.toString() },
        'patient'
      ).catch(err => console.error('Error sending patient notification:', err));
    }

    res.status(200).json({ success: true, message: "Booking updated", data: booking });
  } catch (error) {
    console.error("UPDATE_BOOKING_ERROR:", error);
    res.status(500).json({ success: false, message: "Update failed: " + error.message });
  }
};

// 6. Upload Test Report (Admin / Lab Owner)
export const uploadReport = async (req, res) => {
  try {
    const { id } = req.params;

    if (!req.file) {
      return res.status(400).json({ success: false, message: "No report file provided" });
    }

    const reportPath = toRelativePath(req.file.path);
    const finalReportUrl = `https://api.laboindia.com/${reportPath}`;

    // Try Booking (direct) first
    let booking = await Booking.findById(id);
    if (booking) {
      if (booking.status !== "Completed") {
        return res.status(400).json({ success: false, message: "Please mark the booking as Completed before uploading the report" });
      }
      booking.reportFile = finalReportUrl;
      booking.reportUploadedAt = new Date();
      booking.reportStatus = "Uploaded";
      booking.status = "Completed";
      
      // Transfer First Booking Cashback from Patient to Lab
      if (booking.cashbackEarned > 0) {
        const Patient = (await import("../model/patient/patient.model.js")).default;
        const patient = await Patient.findById(booking.patient);
        const Registration = (await import("../model/registration.model.js")).default;
        const lab = await Registration.findById(booking.registration);

        if (patient && lab) {
          // Deduct from Patient
          patient.walletBalance = (patient.walletBalance || 0) - booking.cashbackEarned;
          await patient.save();

          const Transaction = (await import("../model/transaction.model.js")).default;
          await new Transaction({
            userId: patient._id,
            userType: 'Patient',
            amount: booking.cashbackEarned,
            type: 'debit',
            status: 'success',
            description: 'Cashback Transferred to Lab on Report Upload',
            relatedBooking: booking._id,
          }).save();

          // Credit to Lab
          lab.walletBalance = (lab.walletBalance || 0) + booking.cashbackEarned;
          await lab.save();

          const WalletTransaction = (await import("../model/walletTransaction.model.js")).default;
          await WalletTransaction.create({
             labId: lab._id,
             amount: booking.cashbackEarned,
             type: "credit",
             description: "First Booking Reward Transferred from Patient",
             relatedBookingId: booking._id
          });

          // Set to 0 so it doesn't transfer again if they re-upload
          booking.cashbackEarned = 0;
        }
      }

      rewardLabForFirstCompletedBooking({
        bookingId: booking._id,
        labId: booking.registration,
        patientId: booking.patient
      }).catch(err => console.error("Error rewarding lab on admin direct report upload:", err));

      await booking.save();

      // Notify Patient
      if (booking.patient) {
        const patientId = booking.patient.toString();
        const title = 'Report Uploaded';
        const message = 'Your test report is now available to download.';
        
        import("../model/patientNotification.model.js").then(({ default: PatientNotification }) => {
          PatientNotification.create({
            patientId: patientId,
            title: title,
            message: message,
            type: 'report_ready',
            relatedBookingId: booking._id
          }).catch(err => console.error('Error saving DB notification:', err));
        }).catch(err => {});

        await sendNotificationToUser(
          patientId, 
          title, 
          message, 
          { type: 'report_uploaded', bookingId: id }, 
          'patient'
        ).catch(err => console.error('Error sending patient notification:', err));
      }

      return res.status(200).json({ success: true, message: "Report uploaded successfully", data: booking });
    }

    // Try TestBooking (app)
    let testBooking = await TestBooking.findById(id);
    if (testBooking) {
      if (testBooking.bookingStatus !== "Completed") {
        return res.status(400).json({ success: false, message: "Please mark the booking as Completed before uploading the report" });
      }
      testBooking.reportFile = finalReportUrl;
      testBooking.reportStatus = "Uploaded";
      testBooking.bookingStatus = "Completed";

      rewardLabForFirstCompletedBooking({
        bookingId: testBooking._id,
        labId: testBooking.labId,
        patientId: testBooking.patientId
      }).catch(err => console.error("Error rewarding lab on admin test booking report upload:", err));

      await testBooking.save();

      // Notify Patient
      if (testBooking.patientId) {
        const patientId = testBooking.patientId.toString();
        const title = 'Report Uploaded';
        const message = 'Your test report is now available to download.';

        import("../model/patientNotification.model.js").then(({ default: PatientNotification }) => {
          PatientNotification.create({
            patientId: patientId,
            title: title,
            message: message,
            type: 'report_ready',
            relatedBookingId: testBooking._id
          }).catch(err => console.error('Error saving DB notification:', err));
        }).catch(err => {});

        await sendNotificationToUser(
          patientId, 
          title, 
          message, 
          { type: 'report_uploaded', bookingId: id }, 
          'patient'
        ).catch(err => console.error('Error sending patient notification:', err));
      }

      return res.status(200).json({ success: true, message: "Report uploaded successfully", data: testBooking });
    }

    return res.status(404).json({ success: false, message: "Booking not found" });
  } catch (error) {
    console.error("UPLOAD_REPORT_ERROR:", error);
    res.status(500).json({ success: false, message: "Upload failed: " + error.message });
  }
};

// 5. Delete Booking
export const deleteBooking = async (req, res) => {
  try {
    const booking = await Booking.findByIdAndDelete(req.params.id);
    if (!booking) {
      return res.status(404).json({ success: false, message: "Booking not found" });
    }
    res.status(200).json({ success: true, message: "Booking deleted successfully" });
  } catch (error) {
    console.error("DELETE_BOOKING_ERROR:", error);
    res.status(500).json({ success: false, message: "Deletion failed: " + error.message });
  }
};

// 7. Download Report — Patient only (verifies ownership)
export const downloadReport = async (req, res) => {
  try {
    const { id } = req.params;
    const patientId = req.user.id;

    // Check in Booking (direct)
    let booking = await Booking.findOne({ _id: id, patient: patientId });
    let reportFile = booking?.reportFile;

    // Check in TestBooking (app) if not found above
    if (!booking) {
      const testBooking = await TestBooking.findOne({ _id: id, patientId });
      if (!testBooking) {
        return res.status(403).json({ success: false, message: "Unauthorized: This report does not belong to you" });
      }
      reportFile = testBooking?.reportFile;
    }

    if (!reportFile) {
      return res.status(404).json({ success: false, message: "Report not uploaded yet" });
    }

    // Extract relative path from full URL if stored as https://api.laboindia.com/uploads/...
    let relativePath = reportFile;
    if (reportFile.startsWith("http")) {
      try {
        const urlObj = new URL(reportFile);
        relativePath = urlObj.pathname.replace(/^\//, ""); // remove leading slash
      } catch (_) {
        relativePath = reportFile.replace(/^https?:\/\/[^/]+\//, "");
      }
    }

    const filePath = path.join(process.cwd(), relativePath);
    console.log(`[downloadReport] Serving file: ${filePath}`);

    if (!fs.existsSync(filePath)) {
      console.error(`[downloadReport] File not found: ${filePath}`);
      return res.status(404).json({ success: false, message: "Report file not found on server" });
    }

    const ext = path.extname(filePath).toLowerCase();
    const mimeTypes = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
    const contentType = mimeTypes[ext] || 'application/octet-stream';

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="report_${id}${ext}"`);
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    fs.createReadStream(filePath).pipe(res);
  } catch (error) {
    console.error("DOWNLOAD_REPORT_ERROR:", error);
    res.status(500).json({ success: false, message: "Download failed: " + error.message });
  }
};
