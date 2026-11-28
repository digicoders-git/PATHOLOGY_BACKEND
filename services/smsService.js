/**
 * Send OTP via MSG91 TRAI DLT approved template:
 * Template: "Your OTP Code is {#var#}. Do not share it with anyone. From DigiCoders. #TeamDigiCoders"
 * Sender ID: DIGICO
 * DLT TE ID: 1307164706435757762
 * Route: 4
 */
export const sendOtpSms = async (mobile, otp) => {
  try {
    const authkey = process.env.SMS_API_AUTHKEY || "370038Amo3cZx0h696a3f7dP1";
    const sender = process.env.SENDER_ID || "DIGICO";
    const route = process.env.SMS_ROUTE || "4";
    const dltTeId = process.env.DLT_TE_ID || "1307164706435757762";

    // Clean Indian 10-digit mobile number
    let cleanMobile = mobile.toString().replace(/\D/g, "");
    if (cleanMobile.length > 10) {
      cleanMobile = cleanMobile.slice(-10);
    }

    // Dynamic approved TRAI DLT template text (driven from .env)
    const rawTemplate = process.env.SMS_DLT_TEMPLATE || "Your OTP Code is {#var#}. Do not share it with anyone. From DigiCoders. #TeamDigiCoders";
    const message = rawTemplate
      .replace(/{#var#}/g, otp)
      .replace(/{#otp#}/g, otp)
      .replace(/{otp}/g, otp);
    const encodedMessage = encodeURIComponent(message);

    // Primary: MSG91 sendhttp API
    const msg91Url = `https://api.msg91.com/api/sendhttp.php?authkey=${authkey}&mobiles=${cleanMobile}&message=${encodedMessage}&sender=${sender}&route=${route}&country=91&DLT_TE_ID=${dltTeId}`;

    console.log(`[SMS Service] Dispatching OTP SMS to ${cleanMobile} via DLT template ${dltTeId}...`);

    let response = await fetch(msg91Url, { method: "GET" });

    // Fallback domain if api.msg91.com fails
    if (!response.ok) {
      console.warn(`[SMS Service] Primary MSG91 gateway returned status ${response.status}, trying fallback control gateway...`);
      const fallbackUrl = `https://control.msg91.com/api/sendhttp.php?authkey=${authkey}&mobiles=${cleanMobile}&message=${encodedMessage}&sender=${sender}&route=${route}&country=91&DLT_TE_ID=${dltTeId}`;
      response = await fetch(fallbackUrl, { method: "GET" });
    }

    const responseText = await response.text();
    console.log(`[SMS Service] Response for ${cleanMobile}:`, responseText);

    // MSG91 returns alphanumeric request ID on success (or error string if failed)
    if (response.ok && responseText && !responseText.toLowerCase().includes("error") && !responseText.toLowerCase().includes("invalid")) {
      return {
        success: true,
        messageId: responseText.trim(),
      };
    } else {
      console.error(`[SMS Service] Delivery failed for ${cleanMobile}:`, responseText);
      return {
        success: false,
        error: responseText,
      };
    }
  } catch (error) {
    console.error("[SMS Service] Exception while sending SMS:", error.message);
    return {
      success: false,
      error: error.message,
    };
  }
};

export default {
  sendOtpSms,
};
