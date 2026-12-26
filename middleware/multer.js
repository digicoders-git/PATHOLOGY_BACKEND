import multer from "multer";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UPLOADS_ROOT = path.join(__dirname, "..", "uploads");

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    let subfolder = "misc";

    if (file.fieldname === "labLogo") subfolder = "registrations/logos";
    else if (file.fieldname === "labBanner") subfolder = "registrations/banners";
    else if (file.fieldname === "certificationFiles") subfolder = "registrations/certifications";
    else if (
      file.fieldname === "pathologyDocs" ||
      file.fieldname === "cmoCertificate" ||
      file.fieldname === "gstCertificate" ||
      file.fieldname === "gstDoc"
    ) subfolder = "registrations/docs";
    else if (file.fieldname === "paymentQr") subfolder = "registrations/qr";
    else if (file.fieldname === "profilePhoto") subfolder = "profiles";
    else if (file.fieldname === "testReport") subfolder = "reports";
    else if (file.fieldname === "categoryIcon") subfolder = "categories";
    else if (file.fieldname === "testImage") subfolder = "tests";
    else if (file.fieldname === "offerImage") subfolder = "offers";
    else if (file.fieldname === "offerBadge" || file.fieldname === "offerBadgeImage") subfolder = "plans";
    else if (file.fieldname === "thumbnail" || file.fieldname === "videoThumbnail") subfolder = "tutorials";
    else if (
      file.fieldname === "catalogueCover" ||
      file.fieldname === "catalogueBanner" ||
      file.fieldname === "catalogueFile" ||
      file.fieldname === "cover" ||
      (req.baseUrl && req.baseUrl.includes("catalogue")) ||
      (req.originalUrl && req.originalUrl.includes("catalogue"))
    ) subfolder = "catalogues";
    else if (file.fieldname === "banner" || file.fieldname === "presentationBanner" || file.fieldname === "presentationFile") subfolder = "presentations";
    else if (
      file.fieldname === "mediaImage" ||
      file.fieldname === "mediaBanner" ||
      file.fieldname === "mediaFile" ||
      file.fieldname === "image" ||
      file.fieldname === "gallery" ||
      file.fieldname === "galleryImages" ||
      (req.baseUrl && req.baseUrl.includes("media")) ||
      (req.originalUrl && req.originalUrl.includes("media"))
    ) subfolder = "media";

    const folder = path.join(UPLOADS_ROOT, subfolder);
    if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });
    cb(null, folder);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, file.fieldname + "-" + uniqueSuffix + path.extname(file.originalname));
  },
});

const fileFilter = (req, file, cb) => {
  if (file.fieldname === "testReport") {
    if (file.mimetype === "application/pdf" || path.extname(file.originalname).toLowerCase() === ".pdf") {
      cb(null, true);
    } else {
      cb(new Error("Only PDF format is allowed for test reports"), false);
    }
  } else {
    cb(null, true);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB Limit
});

export const toRelativeUploadPath = (fileOrPath) => {
  if (!fileOrPath) return "";
  const raw = typeof fileOrPath === "string" ? fileOrPath : fileOrPath.path || "";
  if (!raw) return "";
  const normalized = raw.replace(/\\/g, "/").trim();
  const idx = normalized.indexOf("/uploads/");
  if (idx !== -1) return normalized.slice(idx + 1);
  if (normalized.startsWith("uploads/")) return normalized;
  return normalized.replace(/^\/+/, "");
};

const getRequestOrigin = (req) => {
  const configured = (process.env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
  if (configured) return configured;

  if (req && typeof req.get === "function") {
    const host = (req.get("host") || "").trim();
    if (host && !/^localhost(?::\d+)?$/i.test(host) && !/^127\.0\.0\.1(?::\d+)?$/i.test(host)) {
      const forwardedProto = (req.headers?.["x-forwarded-proto"] || req.protocol || "https")
        .toString()
        .split(",")[0]
        .trim();
      const proto = host.includes("laboindia.com") || host.includes("onrender.com")
        ? "https"
        : (forwardedProto || "https");
      return `${proto}://${host}`;
    }
  }
  return "https://api.laboindia.com";
};

export const toPublicUploadUrl = (fileOrPath, req = null) => {
  if (!fileOrPath) return "";
  if (typeof fileOrPath === "string") {
    const trimmed = fileOrPath.trim();
    if (!trimmed) return "";
    const normalized = trimmed.replace(/\\/g, "/");

    // Preserve external Render upload URLs (upgrade http -> https only; do not rewrite to api.laboindia.com)
    if (/^https?:\/\/[^/]*onrender\.com\/uploads\//i.test(normalized)) {
      return normalized.replace(/^http:\/\//i, "https://");
    }

    // Strip any server filesystem prefix like /www/wwwroot/PATHOLOGY_BACKEND/uploads/...
    const idx = normalized.indexOf("/uploads/");
    if (idx !== -1) {
      return `https://api.laboindia.com/${normalized.slice(idx + 1)}`;
    }
    if (normalized.startsWith("uploads/")) {
      return `https://api.laboindia.com/${normalized}`;
    }
    return normalized
      .replace(/^http:\/\/localhost:\d+/i, "https://api.laboindia.com")
      .replace(/^http:\/\/api\.laboindia\.com/i, "https://api.laboindia.com");
  }

  const rel = toRelativeUploadPath(fileOrPath);
  return rel ? `${getRequestOrigin(req)}/${rel}` : "";
};

export const normalizeLabMediaFields = (obj) => {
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
      c && typeof c === "object" && c.file
        ? { ...c, file: toPublicUploadUrl(c.file) }
        : c
    );
  }
  return obj;
};

export default upload;
