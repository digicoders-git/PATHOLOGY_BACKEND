import Plan from "../model/plan.model.js";
import Razorpay from "razorpay";
import crypto from "crypto";

const getRazorpay = () => new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID || 'rzp_test_6kz5nGEzi8uXRw',
  key_secret: process.env.RAZORPAY_KEY_SECRET || 'SMtig3JkAqFP7nIMpODyyuAL',
});

// Helper to normalize plan input from JSON or FormData
const parsePlanData = async (req) => {
    const b = { ...req.body };
    const planData = {};

    if (b.name !== undefined) planData.name = b.name.trim();
    if (b.price !== undefined) planData.price = Number(b.price) || 0;
    if (b.totalPrice !== undefined) planData.totalPrice = Number(b.totalPrice) || 0;
    if (b.priceLabel !== undefined) planData.priceLabel = b.priceLabel.trim();
    if (b.badgeText !== undefined) planData.badgeText = b.badgeText.trim();
    if (b.duration !== undefined) planData.duration = Number(b.duration) || 30;
    if (b.displayOrder !== undefined) planData.displayOrder = Number(b.displayOrder) || 0;
    if (b.status !== undefined) planData.status = b.status === true || b.status === "true";
    if (b.isPopular !== undefined) planData.isPopular = b.isPopular === true || b.isPopular === "true";

    // Parse features if string
    if (b.features !== undefined) {
        if (typeof b.features === "string") {
            try {
                planData.features = JSON.parse(b.features);
            } catch (e) {
                planData.features = b.features.split(",").map(f => f.trim()).filter(Boolean);
            }
        } else if (Array.isArray(b.features)) {
            planData.features = b.features;
        }
    }

    // Process offerBadge file upload
    if (req.file) {
        const relativePath = req.file.path.replace(/\\/g, "/").replace(/^\/+/, "");
        planData.offerBadge = {
            local: `https://api.laboindia.com/${relativePath}`,
            cloudinary: ""
        };
    } else if (b.removeOfferBadge === "true" || b.removeOfferBadge === true) {
        planData.offerBadge = { local: "", cloudinary: "" };
    }

    return planData;
};

// Create a new plan (Admin)
export const createPlan = async (req, res) => {
    try {
        const planData = await parsePlanData(req);
        const plan = new Plan(planData);
        await plan.save();
        res.status(201).json({ success: true, message: "Subscription Plan created successfully", data: plan });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Get all plans (Public)
export const getPlans = async (req, res) => {
    try {
        const { status } = req.query;
        const query = status ? { status: status === 'true' } : {};
        const plans = await Plan.find(query).sort({ displayOrder: 1, createdAt: -1 }).lean();

        // Ensure offerBadge has a fully qualified, accessible URL
        const normalizedPlans = plans.map(p => {
            if (p.offerBadge && typeof p.offerBadge === "object") {
                const local = p.offerBadge.local || "";
                if (local && !local.startsWith("http://") && !local.startsWith("https://")) {
                    const clean = local.replace(/^\/+/, "");
                    p.offerBadge.local = `https://api.laboindia.com/${clean}`;
                }
            }
            return p;
        });

        res.status(200).json({ success: true, data: normalizedPlans });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Update a plan (Admin)
export const updatePlan = async (req, res) => {
    try {
        const planData = await parsePlanData(req);
        const plan = await Plan.findByIdAndUpdate(req.params.id, planData, { new: true });
        if (!plan) return res.status(404).json({ success: false, message: "Plan not found" });
        res.status(200).json({ success: true, message: "Subscription Plan updated successfully", data: plan });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Reorder plans display sequence (Admin)
export const reorderPlans = async (req, res) => {
    try {
        const { orderedIds } = req.body;
        if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
            return res.status(400).json({ success: false, message: "orderedIds array is required" });
        }

        const bulkOps = orderedIds.map((id, index) => ({
            updateOne: {
                filter: { _id: id },
                update: { $set: { displayOrder: index + 1 } }
            }
        }));

        await Plan.bulkWrite(bulkOps);

        const updatedPlans = await Plan.find({}).sort({ displayOrder: 1, createdAt: -1 });
        res.status(200).json({ 
            success: true, 
            message: "Plan sequence updated successfully", 
            data: updatedPlans 
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Delete a plan (Admin)
export const deletePlan = async (req, res) => {
    try {
        const plan = await Plan.findByIdAndDelete(req.params.id);
        if (!plan) return res.status(404).json({ success: false, message: "Plan not found" });
        res.status(200).json({ success: true, message: "Subscription Plan deleted successfully" });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};// Toggle Plan Status (Admin)
export const togglePlanStatus = async (req, res) => {
    try {
        const plan = await Plan.findById(req.params.id);
        if (!plan) return res.status(404).json({ success: false, message: "Plan not found" });

        plan.status = !plan.status;
        await plan.save();

        res.status(200).json({
            success: true,
            message: `Plan status updated to ${plan.status ? 'Active' : 'Inactive'}`,
            data: plan
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Create Purchase Order for a Plan (Lab)
export const createPlanPurchaseOrder = async (req, res) => {
    try {
        const { planId, useWalletCoins } = req.body;
        const labId = req.user.id;
        
        if (!planId) {
            return res.status(400).json({ success: false, message: "planId is required" });
        }

        const plan = await Plan.findById(planId);
        if (!plan) {
            return res.status(404).json({ success: false, message: "Plan not found" });
        }

        const Registration = (await import("../model/registration.model.js")).default;
        const lab = await Registration.findById(labId);
        if (!lab) {
            return res.status(404).json({ success: false, message: "Lab not found" });
        }

        let coinsUsed = 0;
        const shouldApplyWallet = useWalletCoins === true || useWalletCoins === "true" || useWalletCoins === 1 || useWalletCoins === "1";
        if (shouldApplyWallet && (lab.walletBalance || 0) > 0) {
            coinsUsed = Math.min(Math.floor(lab.walletBalance), plan.price);
        }

        const payableAmount = Math.max(0, plan.price - coinsUsed);

        if (payableAmount === 0) {
            return res.status(400).json({
                success: false,
                message: "Full amount is covered by your wallet balance. Please use the Labo Wallet option to activate."
            });
        }

        const timestamp = Date.now().toString().slice(-8);
        const labIdShort = labId.toString().slice(-8);
        const receipt = `plan_${labIdShort}_${timestamp}`;

        const order = await getRazorpay().orders.create({
            amount: Math.round(payableAmount * 100), // Amount in paise
            currency: "INR",
            receipt: receipt,
            notes: {
                labId: labId.toString(),
                planId: planId.toString(),
                coinsUsed: coinsUsed.toString(),
                planPrice: plan.price.toString(),
                payableAmount: payableAmount.toString()
            },
        });

        res.status(200).json({
            success: true,
            message: "Order created successfully",
            data: {
                orderId: order.id,
                amount: order.amount,
                currency: order.currency,
                keyId: process.env.RAZORPAY_KEY_ID || 'rzp_test_6kz5nGEzi8uXRw',
                plan: { name: plan.name, price: plan.price },
                coinsUsed: coinsUsed,
                payableAmount: payableAmount
            },
        });
    } catch (error) {
        const errorMsg = error?.error?.description || error?.message || "Failed to create order";
        res.status(500).json({ success: false, message: errorMsg });
    }
};

// Verify Payment and Activate Plan (Lab)
export const verifyPlanPurchase = async (req, res) => {
    try {
        const labId = req.user.id;
        const { razorpay_order_id, razorpay_payment_id, razorpay_signature, planId } = req.body;

        if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature || !planId) {
            return res.status(400).json({ success: false, message: "Missing payment details or planId" });
        }

        // Verify signature
        const body = razorpay_order_id + "|" + razorpay_payment_id;
        const expectedSignature = crypto
            .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
            .update(body)
            .digest("hex");

        if (expectedSignature !== razorpay_signature) {
            return res.status(400).json({ success: false, message: "Payment verification failed. Invalid signature." });
        }

        const Registration = (await import("../model/registration.model.js")).default;

        // Prevent replay: ensure this payment/order hasn't already activated a plan
        const alreadyProcessed = await Registration.findOne({
            $or: [
                { "purchasedPlans.razorpayPaymentId": razorpay_payment_id },
                { "purchasedPlans.razorpayOrderId": razorpay_order_id },
            ],
        });
        if (alreadyProcessed) {
            return res.status(400).json({
                success: false,
                message: "This payment has already been verified and processed.",
            });
        }

        const plan = await Plan.findById(planId);
        if (!plan) {
            return res.status(404).json({ success: false, message: "Plan not found" });
        }

        const lab = await Registration.findById(labId);
        if (!lab) {
            return res.status(404).json({ success: false, message: "Lab not found" });
        }

        // Verify Razorpay order & payment status directly with Razorpay API
        const rzp = getRazorpay();
        const [razorpayOrder, razorpayPayment] = await Promise.all([
            rzp.orders.fetch(razorpay_order_id),
            rzp.payments.fetch(razorpay_payment_id),
        ]);

        if (!razorpayOrder || !razorpayPayment) {
            return res.status(400).json({ success: false, message: "Unable to verify payment with Razorpay." });
        }

        if (
            razorpayOrder.notes?.labId &&
            razorpayOrder.notes.labId.toString() !== labId.toString()
        ) {
            return res.status(403).json({ success: false, message: "Payment order does not belong to this lab." });
        }

        if (
            razorpayOrder.notes?.planId &&
            razorpayOrder.notes.planId.toString() !== planId.toString()
        ) {
            return res.status(400).json({ success: false, message: "Payment order plan mismatch." });
        }

        if (
            razorpayPayment.order_id !== razorpay_order_id ||
            !["captured", "authorized"].includes(razorpayPayment.status) ||
            Number(razorpayPayment.amount || 0) < Number(razorpayOrder.amount || 0)
        ) {
            return res.status(400).json({
                success: false,
                message: "Payment not completed or captured on Razorpay.",
            });
        }

        const finalCoinsUsed = Number(razorpayOrder.notes?.coinsUsed) || 0;
        const amountPaidRupees = Math.round(Number(razorpayPayment.amount || 0) / 100);

        // Deduct wallet coins if used
        if (finalCoinsUsed > 0) {
            const coinsToDeduct = Math.min(lab.walletBalance || 0, finalCoinsUsed);
            if (coinsToDeduct > 0) {
                lab.walletBalance = Math.max(0, (lab.walletBalance || 0) - coinsToDeduct);

                const WalletTransaction = (await import("../model/walletTransaction.model.js")).default;
                await WalletTransaction.create({
                    labId: lab._id,
                    amount: coinsToDeduct,
                    type: "debit",
                    description: `Used ${coinsToDeduct} Labo Coins for purchasing plan: ${plan.name}`,
                    status: "success"
                });
            }
        }

        // Calculate expiry date based on plan duration (in days)
        const now = new Date();
        const expiryDate = new Date(now);
        expiryDate.setDate(expiryDate.getDate() + plan.duration);

        // Add purchased plan to lab's history
        lab.purchasedPlans.push({
            planId: plan._id,
            purchaseDate: now,
            expiryDate: expiryDate,
            paymentMethod: "online",
            amountPaid: amountPaidRupees,
            razorpayOrderId: razorpay_order_id,
            razorpayPaymentId: razorpay_payment_id,
            status: "active"
        });

        // Set previous active plans as expired
        lab.purchasedPlans.forEach(p => {
            if (p.planId.toString() !== plan._id.toString() && p.status === 'active') {
                p.status = 'expired';
            }
        });

        // Set subscription expiry on the lab record
        lab.subscriptionExpiry = expiryDate;

        await lab.save();

        res.status(200).json({
            success: true,
            message: `Payment verified! ${plan.name} plan activated successfully. Valid until ${expiryDate.toDateString()}.`,
            data: {
                plan: plan.name,
                duration: plan.duration,
                expiryDate: expiryDate,
                isActive: true,
                walletBalance: lab.walletBalance,
                coinsUsed: finalCoinsUsed
            }
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Get lab's booking stats (Lab)
export const getLabBookingStats = async (req, res) => {
    try {
        const labId = req.user.id;
        
        const Registration = (await import("../model/registration.model.js")).default;
        const lab = await Registration.findById(labId).populate('purchasedPlans.planId');
        
        if (!lab) {
            return res.status(404).json({ success: false, message: "Lab not found" });
        }

        // Get global default free bookings limit dynamically
        let globalFreeLimit = 10;
        try {
            const Setting = (await import("../model/settings.model.js")).default;
            const defaultSetting = await Setting.findOne({ key: "defaultFreeBookings" });
            if (defaultSetting) {
                globalFreeLimit = Number(defaultSetting.value);
            }
        } catch (err) {
            console.error("FAILED_TO_FETCH_SETTINGS_IN_STATS:", err);
        }

        const now = new Date();
        const hasActivePlan = lab.subscriptionExpiry && new Date(lab.subscriptionExpiry) > now;
        
        res.status(200).json({
            success: true,
            data: {
                hasActivePlan: hasActivePlan,
                subscriptionExpiry: lab.subscriptionExpiry,
                freeBookingsUsed: lab.usedBookings || 0,
                freeBookingsLimit: globalFreeLimit,
                remainingFreeBookings: hasActivePlan ? null : Math.max(0, globalFreeLimit - (lab.usedBookings || 0)),
                purchasedPlans: lab.purchasedPlans
            }
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Purchase Plan Using Lab Wallet Balance
export const purchasePlanWithWallet = async (req, res) => {
    try {
        const { planId } = req.body;
        const labId = req.user.id;

        if (!planId) {
            return res.status(400).json({ success: false, message: "planId is required" });
        }

        const plan = await Plan.findById(planId);
        if (!plan) {
            return res.status(404).json({ success: false, message: "Plan not found" });
        }

        const Registration = (await import("../model/registration.model.js")).default;
        const lab = await Registration.findById(labId);
        if (!lab) {
            return res.status(404).json({ success: false, message: "Lab not found" });
        }

        const balance = lab.walletBalance || 0;
        if (balance < plan.price) {
            return res.status(400).json({ success: false, message: `Insufficient wallet balance. You need ₹${plan.price} but only have ₹${balance}.` });
        }

        // Deduct balance
        lab.walletBalance = balance - plan.price;

        // Calculate expiry date based on plan duration (in days)
        const now = new Date();
        const expiryDate = new Date(now);
        expiryDate.setDate(expiryDate.getDate() + plan.duration);

        // Add purchased plan to lab's history
        lab.purchasedPlans.push({
            planId: plan._id,
            purchaseDate: now,
            expiryDate: expiryDate,
            paymentMethod: "wallet",
            amountPaid: plan.price,
            status: "active"
        });

        // Set previous active plans as expired
        lab.purchasedPlans.forEach(p => {
            if (p.planId.toString() !== plan._id.toString() && p.status === 'active') {
                p.status = 'expired';
            }
        });

        lab.subscriptionExpiry = expiryDate;
        await lab.save();

        // Create wallet transaction record
        const WalletTransaction = (await import("../model/walletTransaction.model.js")).default;
        await WalletTransaction.create({
            labId: lab._id,
            amount: plan.price,
            type: "debit",
            description: `Deducted for purchasing plan: ${plan.name}`,
            status: "success"
        });

        res.status(200).json({
            success: true,
            message: `Plan purchased successfully using wallet balance! ${plan.name} plan active.`,
            data: {
                subscriptionExpiry: expiryDate,
                walletBalance: lab.walletBalance
            }
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};
