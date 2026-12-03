import Patient from "../../model/patient/patient.model.js";
import Otp from "../../model/patient/otp.model.js";
import LabTestPricing from "../../model/labTestPricing.model.js";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { sendOtpSms } from "../../services/smsService.js";

export const sendOtp = async (req, res) => {
  try {
    const { mobile } = req.body;

    if (!mobile) {
      return res.status(400).json({ success: false, message: "Mobile number is required" });
    }

    // Indian mobile validation (10 digits, starts with 6-9)
    const mobileRegex = /^[6-9]\d{9}$/;
    if (!mobileRegex.test(mobile)) {
      return res.status(400).json({ success: false, message: "Please enter a valid 10-digit Indian mobile number (6-9 starting)" });
    }

    // Generate real 6-digit OTP (test numbers get 123456)
    let otp;
    if (mobile === "9999999999" || mobile === "8888888888") {
      otp = "123456";
    } else {
      otp = Math.floor(100000 + Math.random() * 900000).toString();
    }
    console.log(`[Patient Auth] Generated OTP for ${mobile}: ${otp}`);

    await Otp.deleteMany({ mobile });
    await Otp.create({ mobile, otp });

    // Send SMS via MSG91 TRAI DLT approved template
    const smsResult = await sendOtpSms(mobile, otp);

    res.json({
      success: true,
      message: "OTP sent successfully to your mobile number",
      ...(process.env.NODE_ENV !== "production" && process.env.ALLOW_TEST_OTP === "true" && {
        smsStatus: smsResult.success ? "delivered" : "failed",
      }),
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const verifyOtp = async (req, res) => {
  try {
    const { mobile, otp } = req.body;

    if (!mobile || !otp) {
      return res.status(400).json({ success: false, message: "Mobile and OTP are required" });
    }

    // Allow 123456 for universal testing / App Store testers if configured
    const isMasterTestOtp = otp === "123456" && (process.env.ALLOW_TEST_OTP === "true" || mobile === "9999999999" || mobile === "8888888888");

    const otpData = await Otp.findOne({ mobile, otp });

    if (!otpData && !isMasterTestOtp) {
      return res.status(400).json({ success: false, message: "Invalid or expired OTP" });
    }

    // Strict 5-minute expiry check
    if (otpData && !isMasterTestOtp) {
      const OTP_EXPIRY_MS = 5 * 60 * 1000; // 5 minutes
      const isExpired = Date.now() - new Date(otpData.createdAt).getTime() > OTP_EXPIRY_MS;
      if (isExpired) {
        await Otp.deleteMany({ mobile });
        return res.status(400).json({ success: false, message: "OTP has expired. Please request a new one." });
      }
    }

    // Delete OTP on successful verification so it cannot be reused
    await Otp.deleteMany({ mobile });

    let patient = await Patient.findOne({ mobile });
    let isNewUser = false;

    if (!patient) {
      patient = await Patient.create({ mobile });
      isNewUser = true;
    } else {
      // If patient exists but has no name, they still need to complete profile
      if (!patient.name || patient.name.trim() === '') {
        isNewUser = true;
      }
    }

    const token = jwt.sign(
      { id: patient._id },
      process.env.JWT_SECRET || 'your_default_secret'
    );

    if (otpData) {
      await Otp.deleteOne({ _id: otpData._id });
    }

    res.json({
      success: true,
      message: "Login successful",
      token,
      patient,
      isNewUser,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const updateProfile = async (req, res) => {
  try {
    // If patientId is provided in body, and we use patientAdminAuth, 
    // we can allow admin to update a specific patient.
    // If not, it defaults to the logged-in user's ID (self-update).
    const id = req.body.patientId || req.user.id;
    const updateData = { ...req.body };

    // Validations handled by Schema, but additional checks for file
    if (req.file) {
      const cleanPath = `uploads/profiles/${req.file.filename}`.replace(/^\/+/, '');
      updateData.profileImage = `https://api.laboindia.com/${cleanPath}`;
    }

    // Double check name validation manually if needed for better error message
    // if (updateData.name && updateData.name.trim().split(/\s+/).length < 1) {
    //   return res.status(400).json({ success: false, message: "Name must contain at least two words (e.g., First Last)" });
    // }

    const patient = await Patient.findByIdAndUpdate(
      id,
      updateData,
      { new: true, runValidators: true }
    );

    if (!patient) {
      return res.status(404).json({ success: false, message: "Patient not found" });
    }

    res.json({
      success: true,
      message: "Profile updated successfully",
      patient,
    });
  } catch (error) {
    // Catch Mongoose validation errors
    if (error.name === 'ValidationError') {
      const messages = Object.values(error.errors).map(val => val.message);
      return res.status(400).json({ success: false, message: messages[0] });
    }
    res.status(500).json({ success: false, message: error.message });
  }
};

export const updateStatus = async (req, res) => {
  try {
    const { id } = req.params;

    const patient = await Patient.findById(id);

    if (!patient) {
      return res.status(404).json({ success: false, message: "Patient not found" });
    }

    // Toggle logic: if true -> false, if false -> true
    patient.isActive = !patient.isActive;

    await patient.save();

    // Send push notification for block/unblock
    const title = patient.isActive ? 'Account Activated' : 'Account Blocked';
    const message = patient.isActive 
      ? 'Your account has been activated by the Administrator.' 
      : 'Your account has been blocked by the Administrator. Please contact support.';

    import("../../model/patientNotification.model.js").then(({ default: PatientNotification }) => {
      PatientNotification.create({
        patientId: patient._id,
        title: title,
        message: message,
        type: 'system'
      }).catch(err => console.error('Error saving block DB notification:', err));
    });

    import("../../services/notificationService.js").then(({ sendNotificationToUser }) => {
      sendNotificationToUser(
        patient._id.toString(),
        title,
        message,
        { type: patient.isActive ? 'account_activated' : 'account_blocked' },
        'patient'
      ).catch(err => console.error('Error sending block notification:', err));
    });

    res.json({
      success: true,
      message: `Patient status toggled to ${patient.isActive ? 'Active' : 'Inactive'}`,
      patient,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const getAllPatients = async (req, res) => {
  try {
    const { search, isActive, page = 1, limit = 10 } = req.query;

    let query = {};

    if (search) {
      query.$or = [
        { name: { $regex: search, $options: "i" } },
        { email: { $regex: search, $options: "i" } },
        { mobile: { $regex: search, $options: "i" } },
        { address: { $regex: search, $options: "i" } },
      ];
    }

    if (isActive !== undefined && isActive !== "") {
      query.isActive = isActive === "true";
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);
    const total = await Patient.countDocuments(query);

    const patients = await Patient.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit));

    res.json({
      success: true,
      count: total,
      patients,
      totalPages: Math.ceil(total / parseInt(limit)),
      page: parseInt(page),
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const getProfile = async (req, res) => {
  try {
    const id = req.user.id;
    const patient = await Patient.findById(id);

    if (!patient) {
      return res.status(404).json({ success: false, message: "Patient not found" });
    }

    res.json({
      success: true,
      patient,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const getAllTestPricingForPatient = async (req, res) => {
  try {
    const { search, price, discountPrice, labId, id } = req.query;

    let query = {
      status: true,
      isDeleted: false,
    };

    if (id) {
      query._id = id;
    }

    if (labId) {
      query.registration = labId;
    }

    if (price || discountPrice) {
      query.$and = query.$and || [];
      if (price) query.$and.push({ price: { $gte: price } });
      if (discountPrice) query.$and.push({ discountPrice: { $lte: discountPrice } });
    }

    // Search by test title or lab name
    if (search) {
      const TestService = mongoose.model("TestService");
      const Registration = mongoose.model("Registration");

      const [tests, labs] = await Promise.all([
        TestService.find({ title: { $regex: search, $options: "i" } }).select("_id"),
        Registration.find({ labName: { $regex: search, $options: "i" } }).select("_id"),
      ]);

      const testIds = tests.map((t) => t._id);
      const labIds = labs.map((l) => l._id);

      query.$or = [
        { test: { $in: testIds } },
        { registration: { $in: labIds } },
      ];
    }

    const pricings = await LabTestPricing.find(query)
      .populate("test")
      .populate({
        path: "registration",
        select: "labName labLogo fullAddress city areaName phone email paymentQr upiId",
      })
      .sort({ createdAt: -1 });

    res.json({
      success: true,
      count: pricings.length,
      data: pricings,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
