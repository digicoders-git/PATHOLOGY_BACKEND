import Registration from "../../model/registration.model.js";
import LabTestPricing from "../../model/labTestPricing.model.js";
import Booking from "../../model/booking.model.js";
import TestBooking from "../../model/testBooking.model.js";
import generateToken from "../../config/token.js";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { createNotification } from "../notification.controller.js";
import Otp from "../../model/patient/otp.model.js";
import { sendOtpSms } from "../../services/smsService.js";
import { toPublicUploadUrl } from "../../middleware/multer.js";

// Helper to get full live URL for local uploads
const getLocalUrl = (req, file) => {
  if (!file) return null;
  return toPublicUploadUrl(file);
};

const normalizeLabMediaFields = (obj) => {
  if (!obj || typeof obj !== "object") return obj;
  const mediaKeys = [
    "labLogo",
    "labBanner",
    "paymentQr",
    "pathologyDocs",
    "cmoCertificate",
    "gstCertificate",
    "gstDoc",
    "nablCert",
  ];
  for (const key of mediaKeys) {
    if (obj[key]) {
      obj[key] = toPublicUploadUrl(obj[key]);
    }
  }
  if (Array.isArray(obj.Certification)) {
    obj.Certification = obj.Certification.map((c) =>
      c && typeof c === "object" && c.file ? { ...c, file: toPublicUploadUrl(c.file) } : c
    );
  }
  return obj;
};

export const sendPathologyOtp = async (req, res) => {
  try {
    const { phone } = req.body;

    if (!phone) {
      return res.status(400).json({ success: false, message: "Phone number is required" });
    }

    // Clean Indian 10-digit mobile number
    let cleanMobile = phone.toString().replace(/\D/g, "");
    if (cleanMobile.length > 10) {
      cleanMobile = cleanMobile.slice(-10);
    }

    const mobileRegex = /^[6-9]\d{9}$/;
    if (!mobileRegex.test(cleanMobile)) {
      return res.status(400).json({ success: false, message: "Please enter a valid 10-digit Indian mobile number" });
    }

    const pathology = await Registration.findOne({
      $or: [
        { phone: cleanMobile },
        { ownerPhone: cleanMobile },
        { whatsapp: cleanMobile },
      ],
    });

    if (!pathology) {
      return res.status(404).json({
        success: false,
        message: "Pathology not found with this phone number. Please register your lab first.",
      });
    }

    if (pathology.approvalStatus === "rejected") {
      return res.status(403).json({
        success: false,
        isRejected: true,
        message: "Your registration request was rejected by admin. Please contact support.",
      });
    }

    // Generate real 6-digit OTP (test numbers get 123456)
    let otp;
    if (cleanMobile === "9999999999" || cleanMobile === "8888888888") {
      otp = "123456";
    } else {
      otp = Math.floor(100000 + Math.random() * 900000).toString();
    }
    console.log(`[Lab Auth] Generated OTP for ${cleanMobile}: ${otp}`);

    await Otp.deleteMany({ mobile: cleanMobile });
    await Otp.create({ mobile: cleanMobile, otp });

    // Send SMS via MSG91 TRAI DLT approved template
    const smsResult = await sendOtpSms(cleanMobile, otp);

    res.json({
      success: true,
      message: "OTP sent successfully to your registered mobile number",
      ...(process.env.NODE_ENV !== "production" && process.env.ALLOW_TEST_OTP === "true" && {
        smsStatus: smsResult.success ? "delivered" : "failed",
      }),
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const loginPathology = async (req, res) => {
  try {
    const { phone, password, otp } = req.body;

    if (!phone) {
      return res.status(400).json({
        success: false,
        message: "Phone number is required",
      });
    }

    if (!password && !otp) {
      return res.status(400).json({
        success: false,
        message: "Password or OTP is required",
      });
    }

    // Clean phone number
    let cleanMobile = phone.toString().replace(/\D/g, "");
    if (cleanMobile.length > 10) {
      cleanMobile = cleanMobile.slice(-10);
    }

    const pathology = await Registration.findOne({
      $or: [
        { phone: cleanMobile },
        { ownerPhone: cleanMobile },
        { whatsapp: cleanMobile },
        { phone },
      ],
    });

    if (!pathology) {
      return res.status(404).json({
        success: false,
        message: "Pathology not found with this phone number",
      });
    }

    if (otp !== undefined && otp !== null && otp !== "") {
      const isMasterTestOtp = (otp === "1234" || otp === "123456") && (process.env.ALLOW_TEST_OTP === "true" || cleanMobile === "9999999999" || cleanMobile === "8888888888");

      const otpData = await Otp.findOne({
        mobile: { $in: [cleanMobile, phone] },
        otp: otp.toString().trim(),
      });

      if (!otpData && !isMasterTestOtp) {
        return res.status(401).json({
          success: false,
          message: "Invalid or expired OTP",
        });
      }

      // Strict 5-minute expiry check
      if (otpData && !isMasterTestOtp) {
        const OTP_EXPIRY_MS = 5 * 60 * 1000; // 5 minutes
        const isExpired = Date.now() - new Date(otpData.createdAt).getTime() > OTP_EXPIRY_MS;
        if (isExpired) {
          await Otp.deleteMany({ mobile: { $in: [cleanMobile, phone] } });
          return res.status(401).json({
            success: false,
            message: "OTP has expired. Please request a new one.",
          });
        }
      }

      // Delete OTP on successful verification so it cannot be reused
      await Otp.deleteMany({ mobile: { $in: [cleanMobile, phone] } });
    } else {
      // Secure password check
      let isMatch = false;

      // Check if it's a bcrypt hash
      const isHash = pathology.password && pathology.password.startsWith('$2');

      if (isHash) {
        isMatch = await bcrypt.compare(password, pathology.password);
      } else {
        // Direct comparison for plain text (old data)
        isMatch = pathology.password === password;
      }

      if (!isMatch) {
        return res.status(401).json({
          success: false,
          message: "Invalid phone number or password",
        });
      }
    }

    // Check if account was rejected
    if (pathology.approvalStatus === "rejected") {
      return res.status(403).json({
        success: false,
        isRejected: true,
        message: "Your registration request was rejected by admin. Please contact support.",
      });
    }

    // Allow pending and hold accounts to login so they can complete profile and check dashboard.
    // Only block if account is inactive and NOT pending or on hold.
    if (!pathology.status && pathology.approvalStatus !== "pending" && pathology.approvalStatus !== "hold") {
      return res.status(403).json({
        success: false,
        message: "Your account is currently inactive. Please contact administrator.",
      });
    }

    const token = generateToken(pathology._id, pathology.role || "pathology");

    const pathologyData = normalizeLabMediaFields(pathology.toObject());
    delete pathologyData.password;

    res.status(200).json({
      success: true,
      message: "Login successful",
      token,
      data: pathologyData,
    });
  } catch (error) {
    console.error("PATHOLOGY_LOGIN_ERROR:", error);
    res.status(500).json({
      success: false,
      message: "Server error during login",
      error: error.message,
    });
  }
};

export const getPathologyProfile = async (req, res) => {
  try {
    const pathology = await Registration.findById(req.user.id)
      .populate("parent")
      .populate("selectedTests");

    if (!pathology) {
      return res.status(404).json({ success: false, message: "Pathology not found" });
    }

    const testPricing = await LabTestPricing.find({
      registration: req.user.id,
      isDeleted: false
    }).populate("test");

    res.status(200).json({
      success: true,
      data: {
        ...normalizeLabMediaFields(pathology.toObject()),
        testPricing: testPricing,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const updatePathologyProfile = async (req, res) => {
  try {
    const id = req.user.id;
    const formData = { ...req.body };
    let unsetEmail = false;

    if (typeof formData.email === "string") {
      const trimmedEmail = formData.email.trim();
      if (trimmedEmail) {
        formData.email = trimmedEmail;
      } else {
        delete formData.email;
        unsetEmail = true;
      }
    }

    // Check if phone or email already exists for another pathology
    if (formData.phone || formData.email) {
      const existingPathology = await Registration.findOne({
        _id: { $ne: id },
        $or: [
          ...(formData.phone ? [{ phone: formData.phone }] : []),
          ...(formData.email ? [{ email: formData.email }] : [])
        ]
      });

      if (existingPathology) {
        return res.status(400).json({
          success: false,
          message: "Phone or email already registered with another lab"
        });
      }
    }

    // Handle numbers
    if (formData.establishmentYear === "") formData.establishmentYear = null;
    if (formData.latitude) formData.latitude = Number(formData.latitude);
    if (formData.longitude) formData.longitude = Number(formData.longitude);

    if (formData.latitude && formData.longitude) {
      formData.location = {
        type: "Point",
        coordinates: [Number(formData.longitude), Number(formData.latitude)]
      };
    }

    // Handle files (supports upload.any() array or upload.fields() object)
    const certUploadedFiles = [];
    if (req.files) {
      const fileList = Array.isArray(req.files)
        ? req.files
        : Object.values(req.files).flat();

      for (const f of fileList) {
        const url = getLocalUrl(req, f);
        if (f.fieldname === "labLogo") formData.labLogo = url;
        else if (f.fieldname === "labBanner") formData.labBanner = url;
        else if (f.fieldname === "pathologyDocs") formData.pathologyDocs = url;
        else if (f.fieldname === "cmoCertificate") formData.cmoCertificate = url;
        else if (f.fieldname === "nablCert") formData.nablCert = url;
        else if (f.fieldname === "gstCertificate" || f.fieldname === "gstDoc") {
          formData.gstCertificate = url;
          formData.gstDoc = url;
        } else if (f.fieldname === "paymentQr") {
          formData.paymentQr = url;
        } else if (f.fieldname === "certificationFiles") {
          certUploadedFiles.push({ file: f, url });
        }
      }
    }

    // Parse JSON fields
    try {
      if (typeof formData.selectedTests === "string") {
        formData.selectedTests = JSON.parse(formData.selectedTests);
      }
      if (formData.certifications && !formData.Certification) {
        formData.Certification = formData.certifications;
      }
      if (typeof formData.Certification === "string") {
        formData.Certification = JSON.parse(formData.Certification);
      }
      if (!Array.isArray(formData.Certification)) {
        formData.Certification = [];
      }

      // Map certification files using certificationFileNames if provided
      if (certUploadedFiles.length > 0) {
        let certFileNames = [];
        if (req.body.certificationFileNames) {
          try {
            certFileNames = typeof req.body.certificationFileNames === "string" && req.body.certificationFileNames.startsWith("[")
              ? JSON.parse(req.body.certificationFileNames)
              : (Array.isArray(req.body.certificationFileNames) ? req.body.certificationFileNames : [req.body.certificationFileNames]);
          } catch (_) {}
        }

        certUploadedFiles.forEach((cf, index) => {
          const targetName = certFileNames[index];
          if (targetName) {
            const match = formData.Certification.find(c => c && c.name === targetName);
            if (match) {
              match.file = cf.url;
            } else {
              formData.Certification.push({ name: targetName, file: cf.url });
            }
            if (targetName === "CMO") formData.cmoCertificate = cf.url;
            if (targetName === "Clinical Health Licence") formData.pathologyDocs = cf.url;
            if (targetName === "NABL") formData.nablCert = cf.url;
          } else if (formData.Certification[index]) {
            formData.Certification[index].file = cf.url;
          } else {
            formData.Certification.push({
              name: cf.file.originalname.split(".")[0],
              file: cf.url,
            });
          }
        });
      }
    } catch (e) {
      console.error("Parse error in pathology update:", e);
    }

const resolveDiscountPercent = (price, discountPrice, rawPercent) => {
  const cleanRaw = rawPercent !== undefined && rawPercent !== null ? String(rawPercent).trim() : "";
  if (cleanRaw && cleanRaw !== "0%" && cleanRaw !== "0") {
    return cleanRaw.endsWith("%") ? cleanRaw : `${cleanRaw}%`;
  }
  const numPrice = Number(price) || 0;
  const numDiscount = Number(discountPrice) || 0;
  if (numPrice > 0 && numDiscount >= 0 && numDiscount < numPrice) {
    const rounded = Math.round(((numPrice - numDiscount) / numPrice) * 100 * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded}%`;
  }
  return "0%";
};

    // Handle selectedTests array: extract IDs and upsert LabTestPricing
    if (Array.isArray(formData.selectedTests)) {
      const testIds = [];
      const pricingUpdates = [];
      for (const item of formData.selectedTests) {
        if (typeof item === 'object' && item !== null && item._id) {
          testIds.push(item._id);
          const itemPrice = Number(item.lab_price ?? item.price ?? 0);
          const itemDiscountPrice = Number(item.lab_discount_price ?? item.discountPrice ?? itemPrice);
          pricingUpdates.push({
            registration: id,
            test: item._id,
            price: itemPrice,
            discountPrice: itemDiscountPrice,
            discountPercent: resolveDiscountPercent(
              itemPrice,
              itemDiscountPrice,
              item.discount_percent ?? item.discountPercent
            ),
            addedBy: id,
          });
        } else {
          testIds.push(item);
        }
      }
      formData.selectedTests = testIds;

      if (pricingUpdates.length > 0) {
        try {
          for (const pu of pricingUpdates) {
            await LabTestPricing.findOneAndUpdate(
              { registration: id, test: pu.test },
              { $set: pu, $setOnInsert: { isDeleted: false } },
              { upsert: true, new: true }
            );
          }
        } catch (priceErr) {
          console.error("Pricing update error in profile update:", priceErr);
        }
      }
    }

    // Hash password if updating
    if (formData.password) {
      formData.password = await bcrypt.hash(formData.password, 10);
    }

    // Convert booleans
    ['homeCollection', 'is24x7', 'emergency', 'ambulanceService', 'nabl', 'isProfileComplete', 'declarationAccepted'].forEach(key => {
      if (formData[key] === "true") formData[key] = true;
      if (formData[key] === "false") formData[key] = false;
    });

    const updatePayload = unsetEmail
      ? { $set: formData, $unset: { email: 1 } }
      : formData;
    const updated = await Registration.findByIdAndUpdate(id, updatePayload, { new: true });

    if (!updated) {
      return res.status(404).json({ success: false, message: "Pathology not found" });
    }

    // Trigger admin notification when profile is completed and submitted for verification
    if (formData.isProfileComplete === true) {
      createNotification(
        "Lab Profile Completed 📋",
        `${updated.labName || "A registered lab"} has completed their full profile and submitted documents for 48-hour verification.`,
        "registration",
        "/dashboard/registrations",
        updated._id
      ).catch(() => {});
    }

    res.status(200).json({
      success: true,
      message: "Profile updated successfully",
      data: normalizeLabMediaFields(updated.toObject ? updated.toObject() : updated),
    });
  } catch (error) {
    console.error("Pathology Update Error:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to update profile",
    });
  }
};

// 1. Get tests selected by the lab with their current pricing
export const getMySelectedTests = async (req, res) => {
  try {
    const labId = req.user.id;
    
    // Get lab to see selected tests
    const lab = await Registration.findById(labId).populate("selectedTests");
    if (!lab) return res.status(404).json({ success: false, message: "Lab not found" });

    // Get current pricings set by the lab
    const pricings = await LabTestPricing.find({ registration: labId, isDeleted: false });

    // Combine test details with lab-specific pricing
    const combinedData = lab.selectedTests.map(test => {
      const pricing = pricings.find(p => p.test && p.test.toString() === test._id.toString());
      const labPrice = Number(pricing ? pricing.price : test.price) || 0;
      const labDiscountPrice = Number(pricing ? pricing.discountPrice : test.price) || 0;
      const discountPercent = resolveDiscountPercent(labPrice, labDiscountPrice, pricing?.discountPercent);
      return {
        _id: test._id,
        title: test.title,
        test_code: test.test_code,
        image: test.image,
        mrp: test.mrp,
        lab_price: labPrice,
        lab_discount_price: labDiscountPrice,
        discountPercent,
        pricingId: pricing ? pricing._id : null
      };
    });

    res.status(200).json({
      success: true,
      data: combinedData
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 2. Update pricing for a single test
export const updateSingleTestPricing = async (req, res) => {
  try {
    const labId = req.user.id;
    const { testId, price, discountPrice, discountPercent } = req.body;

    if (!testId) {
      return res.status(400).json({ success: false, message: "testId is required" });
    }

    const numPrice = Number(price) || 0;
    const numDiscountPrice = Number(discountPrice ?? price) || 0;
    const finalDiscountPercent = resolveDiscountPercent(numPrice, numDiscountPrice, discountPercent);

    // Upsert pricing: Update if exists, create if not
    const pricing = await LabTestPricing.findOneAndUpdate(
      { registration: labId, test: testId },
      { 
        price: numPrice, 
        discountPrice: numDiscountPrice, 
        discountPercent: finalDiscountPercent,
        addedBy: labId,
        isDeleted: false,
        status: true
      },
      { new: true, upsert: true }
    );

    res.status(200).json({
      success: true,
      message: "Test pricing updated successfully",
      data: pricing
    });
  } catch (error) {
    console.error("Update Single Test Pricing Error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};
// 3. Get Lab Dashboard Analytics (Total bookings, completed, total tests, etc.)
export const getLabDashboardData = async (req, res) => {
  try {
    const labId = req.user.id;
    const labObjectId = new mongoose.Types.ObjectId(labId);

    // 1. Get Lab Details & Test Count
    const lab = await Registration.findById(labId)
      .populate("parent")
      .select("-password");

    if (!lab) {
      return res.status(404).json({ success: false, message: "Lab not found" });
    }

    // 2. Get Counts from Both Systems (Website & App)
    const [
      directTotal,
      directCompleted,
      appTotal,
      appCompleted
    ] = await Promise.all([
      Booking.countDocuments({ registration: labObjectId }),
      Booking.countDocuments({ registration: labObjectId, status: "Completed" }),
      TestBooking.countDocuments({ labId: labObjectId }),
      TestBooking.countDocuments({ labId: labObjectId, bookingStatus: "Completed" })
    ]);

    // 3. Calculate Aggregated Stats
    const totalBookings = directTotal + appTotal;
    const completedBookings = directCompleted + appCompleted;
    const pendingBookings = totalBookings - completedBookings;
    
    // Total Tests is the length of selectedTests array in Registration
    const totalTests = lab.selectedTests ? lab.selectedTests.length : 0;

    res.status(200).json({
      success: true,
      message: "Dashboard analytics fetched successfully",
      data: {
        labDetails: lab,
        stats: {
          totalBookings,
          completedBookings,
          pendingBookings,
          totalTests,
          sourceBreakdown: {
            website: {
              total: directTotal,
              completed: directCompleted,
              pending: directTotal - directCompleted
            },
            app: {
              total: appTotal,
              completed: appCompleted,
              pending: appTotal - appCompleted
            }
          }
        }
      }
    });
  } catch (error) {
    console.error("GET_LAB_DASHBOARD_DATA_ERROR:", error);
    res.status(500).json({ 
      success: false, 
      message: "Error fetching dashboard analytics",
      error: error.message 
    });
  }
};
