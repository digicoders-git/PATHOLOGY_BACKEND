import LabSlot from "../../model/labSlot.model.js";
import TestBooking from "../../model/testBooking.model.js";
import LabTestPricing from "../../model/labTestPricing.model.js";
import mongoose from "mongoose";
import { createNotification } from "../notification.controller.js";
import { sendNotificationToUser, sendNotificationToAdmins } from "../../services/notificationService.js";

/**
 * Get available slots for a lab on a specific date
 */
export const getAvailableSlots = async (req, res) => {
  try {
    const { labId, date } = req.query;

    if (!labId || !date) {
      return res.status(400).json({
        success: false,
        message: "labId and date are required"
      });
    }

    const slots = await LabSlot.find({ labId, date }).sort({ startTime: 1 });

    res.json({
      success: true,
      data: slots,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Book a test direct flow
 */
export const bookTest = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { labTestPricingId, slotId, paymentMode, couponCode, adminDiscountAmount, useWalletCoins } = req.body;
    const patientId = req.user.id;

    if (!labTestPricingId || !slotId) {
      return res.status(400).json({
        success: false,
        message: "labTestPricingId and slotId are required"
      });
    }

    // 1. Fetch Slot and check availability
    const slot = await LabSlot.findById(slotId).session(session);
    if (!slot) {
      throw new Error("Slot not found");
    }
    if (slot.isBooked) {
      throw new Error("Slot already booked. Please choose another slot.");
    }

    // 2. Fetch Lab Test Pricing
    const pricing = await LabTestPricing.findById(labTestPricingId).session(session);
    if (!pricing) {
      throw new Error("Lab Test Pricing not found");
    }

    // 3. Coupon Validation and Discount Calculation
    let baseAmount = pricing.discountPrice ? parseFloat(pricing.discountPrice) : parseFloat(pricing.price);
    let finalAmount = baseAmount;
    let validAdminDiscount = 0;
    let appliedCouponCode = "";

    // 3a. Check for First Booking
    const isFirstBooking = (await TestBooking.countDocuments({ patientId, bookingStatus: { $ne: "Cancelled" } }).session(session)) === 0;

    if (couponCode) {
      const Offer = (await import("../../model/offer.model.js")).default;
      const offer = await Offer.findOne({
        couponCode: { $regex: new RegExp("^" + couponCode + "$", "i") },
        status: true
      }).session(session);

      if (!offer) {
        throw new Error("Invalid or inactive coupon code");
      }

      // Expiry check
      const now = new Date();
      if (offer.validFrom && now < new Date(offer.validFrom)) throw new Error("This coupon is not valid yet");
      if (offer.validTo && now > new Date(offer.validTo)) throw new Error("This coupon has expired");

      // Lab specificity
      if (offer.labId && offer.labId.toString() !== pricing.registration.toString()) {
        throw new Error("This coupon is not valid for the selected lab");
      }

      // One-Time Use check
      const previousBooking = await TestBooking.findOne({
        patientId: patientId,
        couponCode: { $regex: new RegExp("^" + couponCode + "$", "i") },
        bookingStatus: { $ne: "Cancelled" }
      }).session(session);

      if (previousBooking) {
        throw new Error("You have already used this coupon");
      }

      // Calculate discount
      let discountValue = 0;
      if (offer.discountPercent && offer.discountPercent > 0) {
        discountValue = (baseAmount * offer.discountPercent) / 100;
      } else if (offer.discountAmount && offer.discountAmount > 0) {
        discountValue = offer.discountAmount;
      }

      finalAmount = Math.max(0, baseAmount - discountValue);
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
        throw new Error("Minimum order amount of ₹500 is required to use wallet coins.");
      }
      const Patient = (await import("../../model/patient/patient.model.js")).default;
      const patientDoc = await Patient.findById(patientId).session(session);
      if (patientDoc && (patientDoc.walletBalance || 0) > 0) {
        coinsUsed = Math.min(patientDoc.walletBalance, finalAmount);
        finalAmount = Math.max(0, finalAmount - coinsUsed);
      }
    }

    // 4. Create Booking
    const bookingData = {
      patientId,
      labTestPricingId,
      labId: pricing.registration,
      bookingDate: slot.date,
      slotId,
      amount: finalAmount,
      baseAmount: baseAmount,
      totalDiscount: baseAmount - finalAmount,
      paymentMode: paymentMode || "Cash on Collection",
      paymentStatus: paymentMode === "Online" ? "Paid" : "Pending",
      bookingStatus: "Pending",
      couponCode: appliedCouponCode,
      adminDiscountAmount: validAdminDiscount,
    };

    const booking = new TestBooking(bookingData);
    await booking.save({ session });

    // Deduct wallet coins if used
    if (coinsUsed > 0) {
      const Patient = (await import("../../model/patient/patient.model.js")).default;
      await Patient.findByIdAndUpdate(patientId, { $inc: { walletBalance: -coinsUsed } }, { session });

      const Transaction = (await import("../../model/transaction.model.js")).default;
      const coinTx = new Transaction({
        userId: patientId,
        userType: 'Patient',
        amount: coinsUsed,
        type: 'debit',
        status: 'success',
        description: `Used ${coinsUsed} Labo Coins for Booking`,
        relatedBooking: booking._id,
      });
      await coinTx.save({ session });
    }

    // Handle First Booking Wallet Credit
    if (isFirstBooking) {
      const Patient = (await import("../../model/patient/patient.model.js")).default;
      await Patient.findByIdAndUpdate(patientId, { $inc: { walletBalance: 100 } }, { session });
      
      const Transaction = (await import("../../model/transaction.model.js")).default;
      await new Transaction({
        userId: patientId,
        userType: 'Patient',
        amount: 100,
        type: 'credit',
        status: 'success',
        description: 'Cashback for First Booking',
        relatedBooking: booking._id,
      }).save({ session });
    }

    // 5. Create Transaction Record for Payment
    const Transaction = (await import("../../model/transaction.model.js")).default;
    const transactionData = {
      userId: patientId,
      userType: 'Patient',
      relatedBooking: booking._id,
      amount: finalAmount,
      type: 'debit',
      paymentMode: paymentMode || "Cash on Collection",
      status: paymentMode === "Online" ? "success" : "pending",
      description: `Payment for Test Booking (Slot: ${slot.startTime}-${slot.endTime})`
    };
    const transaction = new Transaction(transactionData);
    await transaction.save({ session });

    // 5. Update Slot status
    slot.isBooked = true;
    await slot.save({ session });

    await session.commitTransaction();
    session.endSession();

    // Get patient and lab details for notification
    const Patient = (await import("../../model/patient/patient.model.js")).default;
    const patient = await Patient.findById(patientId);
    const labPopulated = await booking.populate('labId');

    // Get test name from pricing
    const pricingWithTest = await LabTestPricing.findById(labTestPricingId).populate('test', 'title');
    const testTitle = pricingWithTest?.test?.title || 'Test';
    const labName = labPopulated?.labId?.labName || 'Unknown Lab';

    // Prepare notification data
    const notificationData = {
      type: 'new_booking',
      bookingId: booking._id.toString(),
      patientName: patient?.name || 'Unknown Patient',
      patientPhone: patient?.mobile || patient?.phone || 'N/A',
      labName: labName,
      testName: testTitle,
      amount: String(finalAmount),
      bookingDate: slot.date || '',
      slotTime: `${slot.startTime} - ${slot.endTime}`,
      paymentMode: paymentMode || 'Cash on Collection',
      timestamp: new Date().toISOString()
    };

    // Send notification to Lab
    if (pricing.registration) {
      await sendNotificationToUser(
        pricing.registration.toString(),
        'New Test Booking Received!',
        `Patient: ${patient?.name || 'Patient'} | Test: ${testTitle} | Slot: ${slot.startTime}-${slot.endTime} | Amount: ₹${finalAmount}`,
        notificationData,
        'pathology'
      ).catch(err => console.error('Error sending lab notification:', err));
    }

    // Send notification to all Admins
    await sendNotificationToAdmins(
      'New Test Booking',
      `Lab: ${labName} | Patient: ${patient?.name || 'Unknown'} | Test: ${testTitle} | Amount: ₹${finalAmount}`,
      notificationData
    ).catch(err => console.error('Error sending admin notification:', err));

    // Auto notification — fire and forget
    createNotification(
      "New App Booking",
      `A patient has booked a test via the app.`,
      "booking",
      "/dashboard/bookings",
      booking._id
    ).catch(() => {});

    // Save notification for Patient App History
    const PatientNotification = (await import("../../model/patientNotification.model.js")).default;
    const patNotif = new PatientNotification({
      patientId,
      title: "Booking Confirmed! ✅",
      message: `Your test booking for ${testTitle} at ${labName} has been confirmed.`,
      type: "booking_status",
      relatedBookingId: booking._id
    });
    patNotif.save().catch(() => {});

    // Populate details for confirmation screen
    const confirmedBooking = await TestBooking.findById(booking._id)
      .populate("labId", "labName fullAddress phone areaName city paymentQr upiId")
      .populate({
        path: "labTestPricingId",
        populate: { path: "test", select: "title" }
      })
      .populate("slotId");

    res.status(201).json({
      success: true,
      message: isFirstBooking 
          ? "Booking created! You received ₹100 cashback in your wallet for your first booking." 
          : "Booking created successfully. Waiting for lab confirmation.",
      cashbackEarned: isFirstBooking ? 100 : 0,
      data: confirmedBooking,
    });
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Get patient's bookings
 */
export const getMyBookings = async (req, res) => {
  try {
    const patientId = req.user.id;
    
    // Fetch from new app flow (TestBooking)
    const newBookingsPromise = (await import("../../model/testBooking.model.js")).default.find({ patientId })
      .populate("labId", "labName labLogo fullAddress areaName city phone paymentQr upiId")
      .populate({
        path: "labTestPricingId",
        populate: { path: "test", select: "title" }
      })
      .populate("slotId")
      .sort({ createdAt: -1 });

    // Fetch from old direct flow (Booking)
    const oldBookingsPromise = (await import("../../model/booking.model.js")).default.find({ patient: patientId })
      .populate("registration", "labName labLogo fullAddress areaName city phone paymentQr upiId")
      .populate("tests.test", "title")
      .sort({ createdAt: -1 });

    const [newBookings, oldBookings] = await Promise.all([newBookingsPromise, oldBookingsPromise]);

    // Normalize new bookings
    const normalizedNew = newBookings.map((b) => ({
      _id: b._id,
      bookingId: b.bookingId || b._id.toString().slice(-8).toUpperCase(),
      patientId: b.patientId,
      labId: b.labId,
      labTestPricingId: b.labTestPricingId,
      bookingDate: b.bookingDate,
      slotId: b.slotId,
      amount: b.amount,
      paymentMode: b.paymentMode,
      paymentStatus: b.paymentStatus,
      bookingStatus: b.bookingStatus,
      reportFile: b.reportFile,
      reportStatus: b.reportStatus,
      createdAt: b.createdAt,
      source: "app"
    }));

    // Normalize old bookings
    const normalizedOld = oldBookings.map((b) => ({
      _id: b._id,
      bookingId: b._id.toString().slice(-8).toUpperCase(),
      patientId: b.patient,
      labId: b.registration, // Mapped to labId for UI consistency
      labTestPricingId: { 
        test: { title: b.tests?.map(t => t.test?.title).filter(Boolean).join(", ") || "Multiple Tests" } 
      }, // Mapped to match UI structure
      bookingDate: b.scheduledDate || b.createdAt,
      slotId: { startTime: "N/A", endTime: "N/A", date: "N/A" }, // Mocked slot
      amount: b.finalAmount,
      paymentMode: b.paymentMethod,
      paymentStatus: b.paymentStatus,
      bookingStatus: b.status,
      reportFile: b.reportFile,
      reportStatus: b.reportFile ? "Uploaded" : "Pending",
      createdAt: b.createdAt,
      source: "direct"
    }));

    // Merge and sort
    const mergedBookings = [...normalizedNew, ...normalizedOld].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    res.json({
      success: true,
      count: mergedBookings.length,
      data: mergedBookings,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
