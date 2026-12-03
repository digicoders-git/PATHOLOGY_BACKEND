import mongoose from "mongoose";

const registrationSchema = new mongoose.Schema(
  {
    parent: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Parent",
    },
    labName: {
      type: String,
      required: true,
    },
    labType: {
      type: String,
    },
    establishmentYear: {
      type: Number,
    },
    registrationNumber: {
      type: String,
    },
    labLogo: {
      type: String,
    },
    labBanner: {
      type: String,
    },
    description: {
      type: String,
    },


    fullAddress: {
      type: String,
    },
    areaName: {
      type: String,
    },
    city: {
      type: String,
    },
    state: {
      type: String,
    },
    pincode: {
      type: String,
    },
    latitude: {
      type: Number,
    },
    longitude: {
      type: Number,
    },
    location: {
      type: {
        type: String,
        enum: ["Point"],
        default: "Point",
      },
      coordinates: {
        type: [Number], // [longitude, latitude]
        default: [0, 0],
      },
    },


    phone: {
      type: String,
      required: true,
      unique: true,
    },
    email: {
      type: String,
      required: true,
      unique: true,
    },
    password: {
      type: String,
    },
    whatsapp: {
      type: String,
    },


    ownerName: {
      type: String,
      required: true,
    },
    ownerPhone: {
      type: String,
    },
    ownerEmail: {
      type: String,
    },


    selectedTests: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "TestService",
      },
    ],
    homeCollection: {
      type: Boolean,
      default: false,
    },
    is24x7: {
      type: Boolean,
      default: false,
    },
    emergency: {
      type: Boolean,
      default: false,
    },
    ambulanceService: {
      type: Boolean,
      default: false,
    },

    Certification: [
      {
        name: String,
        file: String,
      },
    ],


    openTime: {
      type: String,
    },
    closeTime: {
      type: String,
    },
    weeklyOff: {
      type: String,
    },


    upiId: {
      type: String,
    },
    paymentQr: {
      type: String,
      default: "",
    },
    bankName: {
      type: String,
    },
    accountNumber: {
      type: String,
    },
    ifscCode: {
      type: String,
    },
    pathologyDocs: {
      type: String,
    },
    cmoCertificate: {
      type: String,
    },
    isGstRegistered: {
      type: Boolean,
      default: false,
    },
    gstin: {
      type: String,
      trim: true,
      default: "",
    },
    gstCertificate: {
      type: String,
      default: "",
    },
    gstDoc: {
      type: String,
      default: "",
    },

    status: {
      type: Boolean,
      default: true,
    },
    isProfileComplete: {
      type: Boolean,
      default: false,
    },
    declarationAccepted: {
      type: Boolean,
      default: false,
    },
    isFeatured: {
      type: Boolean,
      default: false,
    },
    source: {
      type: String,
      enum: ["website", "admin", "app"],
      default: "website",
    },
    approvalStatus: {
      type: String,
      enum: ["pending", "approved", "rejected", "hold"],
      default: "pending",
    },
    adminQuery: {
      type: String,
      default: "",
    },
    rejectReason: {
      type: String,
      default: "",
    },
    role: {
      type: String,
      enum: ["pathology", "admin"],
      default: "pathology",
    },
    freeBookings: {
      type: Number,
      default: 5,
    },
    totalBookings: {
      type: Number,
      default: 5,
    },
    usedBookings: {
      type: Number,
      default: 0,
    },
    subscriptionExpiry: {
      type: Date,
      default: null,
    },
    purchasedPlans: [
      {
        planId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Plan",
        },
        purchaseDate: {
          type: Date,
          default: Date.now,
        },
        expiryDate: {
          type: Date,
        },
        bookingsGranted: {
          type: Number,
        },
        paymentMethod: {
          type: String,
          enum: ["online", "wallet", "admin"],
          default: "online",
        },
        amountPaid: {
          type: Number,
        },
        razorpayOrderId: {
          type: String,
        },
        razorpayPaymentId: {
          type: String,
        },
        status: {
          type: String,
          enum: ["active", "expired"],
          default: "active",
        },
      },
    ],
    fcmTokens: {
      type: [String],
      default: []
    },
    walletBalance: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true }
);

registrationSchema.index({ location: "2dsphere" });

export default mongoose.model("Registration", registrationSchema);
