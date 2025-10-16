import express from "express";
import multer from "multer";
import path from "path";
import { fileURLToPath } from "url";
import { v4 as uuidv4 } from "uuid";
import fss from "fs";
import admin from "firebase-admin";

import fs from "fs/promises";
import pool from "./db.js"; // Import MySQL connection pool
const __filenamet = fileURLToPath(import.meta.url);
const __dirnamet = path.dirname(__filenamet);

// Now you can use __dirname safely
const serviceAccountPath = path.join(__dirnamet, "nextignition-firebase-adminsdk-fbsvc-aa4a35e4bc.json");
const serviceAccount = JSON.parse(await fs.readFile(serviceAccountPath, "utf-8"));

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

const router = express.Router();

/* ---------------------- Multer Setup ---------------------- */
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadPath = path.join(process.cwd(), "uploads", "profile_images");
    fs.mkdir(uploadPath, { recursive: true })
      .then(() => cb(null, uploadPath))
      .catch((err) => {
        console.error("Error creating upload directory:", err);
        cb(err, uploadPath);
      });
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, file.fieldname + "-" + uniqueSuffix + path.extname(file.originalname));
  },
});

/* ---------------------- Multer Setup for Posts ---------------------- */
const postsStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadPath = path.join(process.cwd(), "uploads", "posts");
    fs.mkdir(uploadPath, { recursive: true })
      .then(() => cb(null, uploadPath))
      .catch((err) => {
        console.error("Error creating posts upload directory:", err);
        cb(err, uploadPath);
      });
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, file.fieldname + "-" + uniqueSuffix + path.extname(file.originalname));
  },
});

const uploadPosts = multer({
  storage: postsStorage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: (req, file, cb) => {
    console.log("📂 Uploading file:", file.originalname, "mimetype:", file.mimetype);
    if (file.mimetype && file.mimetype.startsWith("image/")) {
      cb(null, true);
    } else {
      cb(new multer.MulterError("LIMIT_UNEXPECTED_FILE", "Only image files are allowed!"));
    }
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith("image/")) {
      return cb(new Error("Only image files are allowed!"), false);
    }
    cb(null, true);
  },
});

/* ------------------ Ensure user_kyc Table ------------------ */
(async () => {
  try {
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS user_kyc (
        user_id VARCHAR(255) NOT NULL PRIMARY KEY,
        phone_email VARCHAR(255) NOT NULL UNIQUE,
        official_name VARCHAR(255) NOT NULL,
        username VARCHAR(255) NOT NULL UNIQUE,
        address VARCHAR(255) NOT NULL,
        linkedin_id VARCHAR(255),
        links TEXT,
        bio TEXT NOT NULL,
        role ENUM('Founder','Investor','Expert') NOT NULL,
        profile_image_url VARCHAR(255),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);
    console.log("✅ UserKyc table ensured.");

    const [columnCheck] = await pool.execute(
      `SELECT COUNT(*) AS count FROM information_schema.COLUMNS 
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_kyc' AND COLUMN_NAME = 'phone_email'`
    );

    if (columnCheck[0].count === 0) {
      await pool.execute(`
        ALTER TABLE user_kyc 
        ADD COLUMN phone_email VARCHAR(255) UNIQUE NOT NULL AFTER user_id
      `);
      console.log("✅ Added 'phone_email' column.");
    }
  } catch (err) {
    console.error("❌ Failed to ensure schema:", err.message);
  }
})();

/* ---------------------- Routes ---------------------- */
router.get("/", (req, res) => {
  res.json({ message: "API is working" });
});

router.post("/save-token", async (req, res) => {
  const { userId, emailPhone, fcmToken } = req.body;

  if (!userId || !fcmToken) {
    return res.status(400).json({ message: "userId and fcmToken are required" });
  }

  try {
    const connection = await pool.getConnection();

    // Check if a record already exists for this userId and emailPhone
    const [rows] = await connection.query(
      "SELECT id FROM user_tokens WHERE user_id = ? AND email_phone = ?",
      [userId, emailPhone || ""]
    );

    if (rows.length === 0) {
      // No record exists → insert new
      await connection.query(
        "INSERT INTO user_tokens (user_id, email_phone, fcm_token) VALUES (?, ?, ?)",
        [userId, emailPhone || "", fcmToken]
      );
      console.log(`✅ New token inserted for userId: ${userId}`);
    } else {
      // Record exists → update token
      await connection.query(
        "UPDATE user_tokens SET fcm_token = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND email_phone = ?",
        [fcmToken, userId, emailPhone || ""]
      );
      console.log(`🔄 Token updated for userId: ${userId}`);
    }

    connection.release();
    return res.status(200).json({ success: true, message: "Token saved/updated successfully" });
  } catch (err) {
    console.error("❌ Error saving token:", err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

/* ----- Check KYC by phone/email ----- */
router.get("/check-kyc/:phoneEmail", async (req, res) => {
  const { phoneEmail } = req.params;
  if (!phoneEmail) {
    return res.status(400).json({ message: "Phone/Email parameter is required." });
  }

  try {
    const [rows] = await pool.execute(
      "SELECT user_id, username, role, profile_image_url FROM user_kyc WHERE phone_email = ?",
      [phoneEmail]
    );

    if (rows.length > 0) {
      const kycRecord = rows[0];
      return res.status(200).json({
        message: "KYC information found.",
        kycExists: true,
        data: {
          userId: kycRecord.user_id,
          username: kycRecord.username,
          role: kycRecord.role,
          profileImageUrl: kycRecord.profile_image_url,
        },
      });
    } else {
      return res.status(404).json({ message: "KYC information not found.", kycExists: false });
    }
  } catch (err) {
    console.error("❌ KYC check error:", err);
    res.status(500).json({ message: "Internal server error." });
  }
});

/* ----- Submit KYC ----- */
router.post("/submit-kyc", upload.single("profileImage"), async (req, res) => {
  const { userId, phoneEmail, officialName, username, address, linkedinId, links, bio, role } = req.body;
  const profileImageFile = req.file;

  // Log all received fields
  console.log("📝 Received KYC request for userId:", userId);

  if (!userId || !phoneEmail || !officialName || !username || !address || !bio || !role) {
    if (profileImageFile) {
      console.log("🗑️ Deleting uploaded file due to missing fields.");
      await fs.unlink(profileImageFile.path);
    }
    console.log("⚠️ Validation failed: Missing required KYC fields.");
    return res.status(400).json({ message: "Missing required KYC fields." });
  }

  const allowedRoles = ["Founder", "Investor", "Expert"];
  if (!allowedRoles.includes(role)) {
    if (profileImageFile) {
      console.log("🗑️ Deleting uploaded file due to invalid role.");
      await fs.unlink(profileImageFile.path);
    }
    console.log("⚠️ Validation failed: Invalid role provided:", role);
    return res.status(400).json({ message: "Invalid role provided." });
  }

  if (!profileImageFile) {
    console.log("⚠️ Validation failed: Profile image is missing.");
    return res.status(400).json({ message: "Profile image is required." });
  }

  const profileImageUrl = `/uploads/profile_images/${profileImageFile.filename}`;
  console.log("✅ Validation successful. Profile image URL:", profileImageUrl);

  try {
    console.log("🔍 Checking for existing KYC record for user ID:", userId);
    const [existing] = await pool.execute(
      "SELECT user_id FROM user_kyc WHERE user_id = ?",
      [userId]
    );
    if (existing.length > 0) {
      console.log("⚠️ Conflict: KYC record already exists for user ID:", userId);
      await fs.unlink(profileImageFile.path);
      return res.status(409).json({ message: "KYC record already exists." });
    }

    console.log("💾 Inserting new KYC data into the database.");
    await pool.execute(
      `INSERT INTO user_kyc 
         (user_id, phone_email, official_name, username, address, linkedin_id, links, bio, role, profile_image_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId, phoneEmail, officialName, username, address, linkedinId || null, links || null, bio, role, profileImageUrl]
    );

    console.log("✨ KYC data submitted successfully for user:", username);
    res.status(201).json({
      message: "KYC data submitted successfully!",
      kyc: { userId, phoneEmail, officialName, username, address, linkedinId, links, bio, role, profileImageUrl },
    });
  } catch (err) {
    console.error("❌ Submit KYC error:", err.message); // Log the specific error message
    if (profileImageFile) {
      console.log("🗑️ Deleting uploaded file due to database error.");
      await fs.unlink(profileImageFile.path);
    }

    if (err.code === "ER_DUP_ENTRY") {
      if (err.message.includes("username")) {
        console.log("⚠️ Conflict: Username already taken.");
        return res.status(409).json({ message: "Username already taken." });
      }
      if (err.message.includes("phone_email")) {
        console.log("⚠️ Conflict: Phone/Email already registered.");
        return res.status(409).json({ message: "Phone/Email already registered." });
      }
    }
    console.log("🛑 Sending 500 status for unknown internal server error.");
    res.status(500).json({ message: "Internal server error." });
  }
});

/* ----- Create Post ----- */
router.post("/posts", uploadPosts.array("images", 10), async (req, res) => {
  req.setTimeout(300000);  // 5 minutes
  res.setTimeout(300000); 
  console.log("📩 New POST /posts request received");
  console.log("➡️ Body:", req.body);
  console.log("➡️ Files:", req.files?.map(f => f.filename));

  const { title, description, keywords, posted_by } = req.body;
  const imageFiles = req.files;

  if (!title || !description || !posted_by) {
    return res.status(400).json({ message: "Title, description and posted_by are required." });
  }

  if (!imageFiles || imageFiles.length === 0) {
    return res.status(400).json({ message: "At least one image is required." });
  }

  const imageUrls = imageFiles.map((file) => `/uploads/posts/${file.filename}`);
  console.log("🖼️ Image URLs:", imageUrls);

  let keywordsArray = [];
  try {
    if (keywords) {
      keywordsArray = typeof keywords === "string" ? JSON.parse(keywords) : keywords;
      if (!Array.isArray(keywordsArray)) throw new Error("Keywords not array");
    }
  } catch (err) {
    return res.status(400).json({ message: "Keywords must be an array or JSON array string." });
  }

  const postId = uuidv4();
  console.log("🆔 Generated Post ID:", postId);

  try {
    await pool.execute(
      `INSERT INTO posts 
        (post_id, title, description, image_urls, keywords, posted_by) 
      VALUES (?, ?, ?, ?, ?, ?)`,
      [postId, title, description, JSON.stringify(imageUrls), JSON.stringify(keywordsArray), posted_by]
    );

    res.status(201).json({
      message: "Post created successfully",
      post: { post_id: postId, title, description, image_urls: imageUrls, keywords: keywordsArray, posted_by },
    });
  } catch (err) {
    console.error("❌ Error creating post:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});



// Logo storage
const storagelogo = multer.diskStorage({
  destination: (req, file, cb) => {
    console.log("📂 Logo will be uploaded to: uploads/startups/");
    cb(null, "uploads/startups/");
  },
  filename: (req, file, cb) => {
    const uniqueName =
      "logo-" + Date.now() + "-" + Math.round(Math.random() * 1e9) +
      file.originalname.substring(file.originalname.lastIndexOf("."));
    console.log("🖼️ Generated logo filename:", uniqueName);
    cb(null, uniqueName);
  },
});

// Document storage
const storagedoc = multer.diskStorage({
  destination: (req, file, cb) => {
    console.log("📂 Document will be uploaded to: uploads/documents/");
    cb(null, "uploads/documents/");
  },
  filename: (req, file, cb) => {
    const uniqueName =
      "doc-" + Date.now() + "-" + Math.round(Math.random() * 1e9) +
      file.originalname.substring(file.originalname.lastIndexOf("."));
    console.log("📄 Generated document filename:", uniqueName);
    cb(null, uniqueName);
  },
});

// Multer upload for logo and document separately
const uploadf = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      if (file.fieldname === "logo") {
        console.log("📂 Logo will be uploaded to: uploads/startups/");
        cb(null, "uploads/startups/");
      } else if (file.fieldname === "document") {
        console.log("📂 Document will be uploaded to: uploads/documents/");
        cb(null, "uploads/documents/");
      } else {
        cb(new Error("Unexpected field"));
      }
    },
    filename: (req, file, cb) => {
      const uniqueName =
        (file.fieldname === "logo" ? "logo-" : "doc-") +
        Date.now() +
        "-" +
        Math.round(Math.random() * 1e9) +
        file.originalname.substring(file.originalname.lastIndexOf("."));
      console.log(`🖼️ Generated ${file.fieldname} filename:`, uniqueName);
      cb(null, uniqueName);
    },
  }),
}).fields([
  { name: "logo", maxCount: 1 },
  { name: "document", maxCount: 1 },
]);


// Route
router.post("/startups", (req, res) => {
  console.log("📩 Incoming request to /startups");

  uploadf(req, res, async (err) => {
    if (err) {
      console.error("❌ Upload error:", err);
      return res.status(500).json({ success: false, error: err.message });
    }

    console.log("✅ Files uploaded:", req.files);

    const { name, description, industry, owner, skills, youtube, cofounders } = req.body;

    const logoPath = req.files?.logo ? `/uploads/startups/${req.files.logo[0].filename}` : null;
    const documentPath = req.files?.document ? `/uploads/documents/${req.files.document[0].filename}` : null;

    const startup_id = uuidv4();
    console.log("🆔 Generated startup ID:", startup_id);

    try {
      const sql = `
        INSERT INTO startups (startup_id, name, description, logo, document, industry, owner, skills, youtube, cofounders)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;
      const values = [
        startup_id,
        name,
        description,
        logoPath,
        documentPath,
        industry,
        owner,
        skills,
        youtube,
        cofounders,
      ];

      console.log("💾 Executing SQL:", sql, values);
      const [result] = await pool.execute(sql, values);
      console.log("✅ Database insert result:", result);

      res.status(201).json({
        success: true,
        message: "Startup saved successfully",
        data: {
          startup_id,
          name,
          description,
          logo: logoPath,
          document: documentPath,
          industry,
          owner,
          skills: JSON.parse(skills || "[]"),
          youtube,
          cofounders: JSON.parse(cofounders || "[]"),
        },
      });
    } catch (err) {
      console.error("❌ Database error:", err.message);
      res.status(500).json({ success: false, error: "Database error" });
    }
  });
});

// Inside your Express server file (e.g., index.js or routes/user.js)

router.get("/check-username/:username", async (req, res) => {
  const { username } = req.params;
  console.log("📌 [DEBUG] Checking username:", username);

  try {
    const [rows] = await pool.execute(
      "SELECT user_id FROM user_kyc WHERE username = ?",
      [username]
    );
    console.log("📌 [DEBUG] Database query executed. Rows found:", rows.length);

    if (rows.length > 0) {
      console.log("⚠️ [DEBUG] Username already taken:", username);
      return res.json({ exists: true, message: "Username already taken" });
    } else {
      console.log("✅ [DEBUG] Username available:", username);
      return res.json({ exists: false, message: "Username available" });
    }
  } catch (err) {
    console.error("❌ [ERROR] Error checking username:", err);
    return res.status(500).json({ error: "Internal Server Error" });
  }
});



router.get("/startups/:ownerId", async (req, res) => {
  const { ownerId } = req.params;
  console.log("📩 Incoming request for startups with ownerId:", ownerId);

  if (!ownerId) {
    console.log("⚠️ Owner ID is missing in request.");
    return res.status(400).json({ success: false, message: "Owner ID is required." });
  }

  try {
    const sql = `
      SELECT startup_id, name, description, logo, industry, owner, created_at
      FROM startups
      WHERE owner = ?
      ORDER BY created_at DESC
    `;
    console.log("💾 Executing SQL query for owner:", ownerId);

    const [rows] = await pool.execute(sql, [ownerId]);
    console.log("✅ SQL query executed. Rows fetched:", rows.length);

    if (rows.length === 0) {
      console.log("ℹ️ No startups found for ownerId:", ownerId);
      return res.status(404).json({ success: true, message: "No startups found for this user.", startups: [] });
    }

    console.log("🚀 Startups found for ownerId:", ownerId, rows);
    res.status(200).json({
      success: true,
      message: "Startups fetched successfully",
      startups: rows,
    });
  } catch (err) {
    console.error("❌ Error fetching startups:", err.message);
    res.status(500).json({ success: false, error: "Database error" });
  }
});



// ✅ Fetch startup details by startup_id
router.get("/startup/:startupId", async (req, res) => {
  const { startupId } = req.params;
  console.log("📩 Incoming request for startup with ID:", startupId);

  if (!startupId) {
    console.log("⚠️ Startup ID is missing in request.");
    return res
      .status(400)
      .json({ success: false, message: "Startup ID is required." });
  }

  try {
    const sql = `
      SELECT startup_id, name, description, logo, industry, prototype_idea, pitch_deck, owner, about, created_at, project_stage
      FROM startups
      WHERE startup_id = ?
      LIMIT 1
    `;
    console.log("💾 Executing SQL query for startupId:", startupId);

    const [rows] = await pool.execute(sql, [startupId]);
    console.log("✅ SQL query executed. Rows fetched:", rows.length);

    if (rows.length === 0) {
      console.log("ℹ️ No startup found for startupId:", startupId);
      return res
        .status(404)
        .json({ success: false, message: "Startup not found." });
    }

    console.log("🚀 Startup found:", rows[0]);
    res.status(200).json({
      success: true,
      message: "Startup fetched successfully",
      startup: rows[0],
    });
  } catch (err) {
    console.error("❌ Error fetching startup:", err.message);
    res.status(500).json({ success: false, error: "Database error" });
  }
});


// ✅ Update only project_stage
// ✅ Update only project_stage
router.put("/startup/:startupId/project_stage", async (req, res) => {
  const { startupId } = req.params;
  const { current_step } = req.body;

  console.log("📩 Incoming request to update project_stage");
  console.log("➡️ startupId:", startupId);
  console.log("➡️ project_stage (body):", current_step);

  if (!startupId || !current_step) {
    console.log("⚠️ Validation failed: missing startupId or project_stage");
    return res.status(400).json({ success: false, message: "Startup ID and project_stage are required." });
  }

  try {
    const sql = `UPDATE startups SET project_stage = ? WHERE startup_id = ?`;
    console.log("💾 Preparing SQL:", sql);

    const [result] = await pool.execute(sql, [current_step, startupId]);
    console.log("📊 SQL execution result:", result);

    if (result.affectedRows === 0) {
      console.log("ℹ️ No startup found with startupId:", startupId);
      return res.status(404).json({ success: false, message: "Startup not found." });
    }

    console.log("✅ project_stage updated successfully for startup:", startupId);
    res.status(200).json({ success: true, message: "Project stage updated successfully." });
  } catch (err) {
    console.error("❌ Error updating project_stage:", err.message);
    res.status(500).json({ success: false, error: "Database error" });
  }
});


// ✅ Update only about field
router.put("/startup/:startupId/about", async (req, res) => {
  const { startupId } = req.params;
  const { about } = req.body;

  console.log("📩 Incoming request to update about");
  console.log("➡️ startupId:", startupId);
  console.log("➡️ about (body):", about);

  if (!startupId || !about) {
    console.log("⚠️ Validation failed: missing startupId or about");
    return res.status(400).json({ success: false, message: "Startup ID and about are required." });
  }

  try {
    const sql = `UPDATE startups SET about = ? WHERE startup_id = ?`;
    console.log("💾 Preparing SQL:", sql);

    const [result] = await pool.execute(sql, [about, startupId]);
    console.log("📊 SQL execution result:", result);

    if (result.affectedRows === 0) {
      console.log("ℹ️ No startup found with startupId:", startupId);
      return res.status(404).json({ success: false, message: "Startup not found." });
    }

    console.log("✅ about updated successfully for startup:", startupId);
    res.status(200).json({ success: true, message: "About updated successfully." });
  } catch (err) {
    console.error("❌ Error updating about:", err.message);
    res.status(500).json({ success: false, error: "Database error" });
  }
});




// ------------------ Multer Storage ------------------

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const storageY = (folder) =>
  multer.diskStorage({
    destination: async (req, file, cb) => {
      const uploadPath = path.join(__dirname, "uploads", folder);
      await fss.promises.mkdir(uploadPath, { recursive: true });
      cb(null, uploadPath);
    },
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname);
      const filename = `${Date.now()}-${file.originalname.replace(/\s+/g, "_")}`;
      cb(null, filename);
    },
  });

// ------------------ File Filters ------------------
const pdfFilter = (req, file, cb) => {
  const allowed = file.mimetype === "application/pdf" || file.originalname.match(/\.pdf$/i);
  if (allowed) cb(null, true);
  else cb(new Error("Only PDF files are allowed!"), false);
};

// ------------------ Upload Middleware ------------------
const uploadPrototype = multer({
  storage: storageY("prototype_ideas"),
  fileFilter: pdfFilter,
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB
});

const uploadPitchDeck = multer({
  storage: storageY("pitch_decks"),
  fileFilter: pdfFilter,
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB
});

// ------------------ Routes ------------------

// Upload Prototype Idea PDF
router.post("/startup/:startupId/prototype_idea", uploadPrototype.single("file"), async (req, res) => {
  const { startupId } = req.params;
  if (!req.file) return res.status(400).json({ success: false, message: "No file uploaded" });

  const filePath = `/uploads/prototype_ideas/${req.file.filename}`;

  try {
    const sql = `UPDATE startups SET prototype_idea = ? WHERE startup_id = ?`;
    const [result] = await pool.execute(sql, [filePath, startupId]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: "Startup not found" });
    }

    res.status(200).json({ success: true, message: "Prototype Idea uploaded", path: filePath });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: "Database error" });
  }
});

// Upload Pitch Deck PDF
router.post("/startup/:startupId/pitch_deck", uploadPitchDeck.single("file"), async (req, res) => {
  const { startupId } = req.params;
  if (!req.file) return res.status(400).json({ success: false, message: "No file uploaded" });

  const filePath = `/uploads/pitch_decks/${req.file.filename}`;

  try {
    const sql = `UPDATE startups SET pitch_deck = ? WHERE startup_id = ?`;
    const [result] = await pool.execute(sql, [filePath, startupId]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: "Startup not found" });
    }

    res.status(200).json({ success: true, message: "Pitch Deck uploaded", path: filePath });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: "Database error" });
  }
});

router.get('/search-user', async (req, res) => {
  const { username } = req.query;
  console.log('🔍 Search request received for username:', username);

  if (!username) {
    console.warn('⚠️ Username query missing');
    return res.status(400).json({ error: 'Username query is required.' });
  }

  try {
    const query = `
      SELECT user_id, official_name, profile_image_url
      FROM user_kyc
      WHERE username LIKE ?
      LIMIT 10
    `;
    console.log('📦 Executing SQL query:', query, 'with param:', `%${username}%`);

    const [rows] = await pool.execute(query, [`%${username}%`]);
    console.log('✅ Search results:', rows);

    res.status(200).json({ users: rows });
  } catch (err) {
    console.error('❌ Error searching users:', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});


router.get("/posts/search", async (req, res) => {
  try {
    const search = req.query.search ? req.query.search.trim() : "";
    const userId = req.query.userId; 

    if (!userId) {
      return res.status(400).json({ success: false, message: "User ID is required." });
    }

    let query = `
      SELECT 
        p.post_id,
        p.title,
        p.description,
        p.image_urls,
        p.keywords,
        p.views,
        p.posted_by,
        p.created_at,
        u.user_id AS user_id,
        u.official_name AS user_name,
        u.profile_image_url AS profile_pic_url,
        uf.follower_id IS NOT NULL AS is_following,
        COUNT(DISTINCT l.like_id) AS likes_count,
        COUNT(DISTINCT c.comment_id) AS comments_count
      FROM posts p
      JOIN user_kyc u ON p.posted_by = u.user_id
      LEFT JOIN user_follows uf ON uf.following_id = p.posted_by AND uf.follower_id = ?
      LEFT JOIN likes l ON l.post_id = p.post_id
      LEFT JOIN comments c ON c.post_id = p.post_id
    `;

    let values = [userId];

    if (search) {
      query += `
        WHERE p.title LIKE ? 
          OR p.description LIKE ? 
          OR JSON_CONTAINS(p.keywords, JSON_QUOTE(?))
      `;
      values.push(`%${search}%`, `%${search}%`, search);
    }

    query += `
      GROUP BY p.post_id, u.user_id
      ORDER BY p.created_at DESC;
    `;

    const [rows] = await pool.query(query, values);

    const posts = rows.map((row) => {
      let imageUrls = [];
      let keywords = [];

      if (row.image_urls) {
        try {
          const parsed = JSON.parse(row.image_urls);
          imageUrls = Array.isArray(parsed) ? parsed : [parsed];
        } catch (e) {
          imageUrls = [row.image_urls];
        }
      }

      if (row.keywords) {
        try {
          const parsed = JSON.parse(row.keywords);
          keywords = Array.isArray(parsed) ? parsed : [parsed];
        } catch (e) {
          keywords = [row.keywords];
        }
      }

      return {
        ...row,
        image_urls: imageUrls,
        keywords: keywords,
      };
    });

    res.json({ success: true, posts });
  } catch (err) {
    console.error("❌ Error searching posts:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});
// 📌 Fetch all posts by a specific user
router.get("/posts/user/:userId", async (req, res) => {
  console.log('here we go');
  try {
    const userId = req.params.userId;

    let query = `
      SELECT 
        p.post_id,
        p.title,
        p.description,
        p.image_urls,
        p.keywords,
        p.views,
        p.created_at,
        u.official_name AS user_name,
        u.profile_image_url AS profile_pic_url,
        COUNT(DISTINCT l.like_id) AS likes_count,
        COUNT(DISTINCT c.comment_id) AS comments_count
      FROM posts p
      JOIN user_kyc u ON p.posted_by = u.user_id
      LEFT JOIN likes l ON l.post_id = p.post_id
      LEFT JOIN comments c ON c.post_id = p.post_id
      WHERE p.posted_by = ?
      GROUP BY p.post_id, u.user_id
      ORDER BY p.created_at DESC
    `;

    console.log(`Executing query for user ID: ${userId}`); // Log the user ID being queried
    const [rows] = await pool.query(query, [userId]);
    console.log(`Found ${rows.length} posts for user ID: ${userId}`); // Log the number of posts found

    const posts = rows.map((row) => {
      let imageUrls = [];
      let keywords = [];

      // Parse image_urls safely
      if (row.image_urls) {
        try {
          const parsed = JSON.parse(row.image_urls);
          imageUrls = Array.isArray(parsed) ? parsed : [parsed];
        } catch (e) {
          console.error(`❌ Error parsing image_urls for post ID ${row.post_id}:`, e); // Log parsing error for image_urls
          imageUrls = [row.image_urls];
        }
      }

      // Parse keywords safely
      if (row.keywords) {
        try {
          const parsed = JSON.parse(row.keywords);
          keywords = Array.isArray(parsed) ? parsed : [parsed];
        } catch (e) {
          console.error(`❌ Error parsing keywords for post ID ${row.post_id}:`, e); // Log parsing error for keywords
          keywords = [row.keywords];
        }
      }

      return {
        ...row,
        image_urls: imageUrls,
        keywords: keywords,
      };
    });

    res.json({ success: true, posts });
  } catch (err) {
    console.error("❌ Error fetching user posts:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});


router.post("/expert/:uuid", async (req, res) => {
  const { uuid} = req.params;
  const { about, skills, education, experience, hourly_rate } = req.body;

  try {
    // Ensure JSON strings are stored
    const sql = `
      INSERT INTO experts (user_id, about, skills, education, experience, hourly_rate)
      VALUES (?, ?, CAST(? AS JSON), CAST(? AS JSON), CAST(? AS JSON), ?)
      ON DUPLICATE KEY UPDATE
        about = VALUES(about),
        skills = VALUES(skills),
        education = VALUES(education),
        experience = VALUES(experience),
        hourly_rate = VALUES(hourly_rate),
        updated_at = CURRENT_TIMESTAMP
    `;

    const [result] = await pool.execute(sql, [
      uuid,
      about || null,
      JSON.stringify(skills || []),
      JSON.stringify(education || []),
      JSON.stringify(experience || []),
      hourly_rate || null,
    ]);

    res.status(200).json({
      success: true,
      message: "Expert data saved successfully",
      affectedRows: result.affectedRows,
    });
  } catch (err) {
    console.error("Error saving expert data:", err);
    res.status(500).json({ success: false, message: "Database error" });
  }
});


// Check if user is registered as Expert
router.get("/expert/:userId/check", async (req, res) => {
  const { userId } = req.params;

  try {
    const sql = `SELECT expert_id FROM experts WHERE user_id = ? LIMIT 1`;
    const [rows] = await pool.execute(sql, [userId]);

    if (rows.length > 0) {
      return res.status(200).json({
        success: true,
        registered: true,
        expert_id: rows[0].expert_id,
        message: "User is already registered as an expert."
      });
    } else {
      return res.status(200).json({
        success: true,
        registered: false,
        message: "User is not registered as an expert."
      });
    }
  } catch (err) {
    console.error(err);
    return res.status(500).json({
      success: false,
      message: "Database error"
    });
  }
});


router.get("/experts", async (req, res) => {
  let { skills, page = 1 } = req.query;
  const limit = 20;
  const pageNum = parseInt(page, 10) || 1;
  const offset = (pageNum - 1) * limit;

  console.log("📥 Incoming request to /experts");
  console.log("Query params:", req.query);
  console.log("Page number:", pageNum, "Limit:", limit, "Offset:", offset);

  try {
    let sql, params;

    if (skills) {
      const skillArray = skills.split(",").map(s => s.trim());
      console.log("🔎 Skills filter received:", skillArray);

      const conditions = skillArray
        .map(() => `JSON_SEARCH(e.skills, 'one', ?) IS NOT NULL`)
        .join(" OR ");

      sql = `
        SELECT 
          e.expert_id, e.user_id, e.about, e.skills, e.education, e.experience, e.hourly_rate,
          u.official_name, u.profile_image_url, u.username
        FROM experts e
        JOIN user_kyc u ON e.user_id = u.user_id
        WHERE ${conditions}
        LIMIT ${limit} OFFSET ${offset}`; // directly insert numbers

      params = [...skillArray];
    } else {
      console.log("ℹ️ No skills filter, fetching all experts");

      sql = `
        SELECT 
          e.expert_id, e.user_id, e.about, e.skills, e.education, e.experience, e.hourly_rate,
          u.official_name, u.profile_image_url, u.username
        FROM experts e
        JOIN user_kyc u ON e.user_id = u.user_id
        LIMIT ${limit} OFFSET ${offset}`; // directly insert numbers

      params = [];
    }

    console.log("📝 Final SQL Query:", sql);
    console.log("📊 Query Params:", params);

    const [rows] = await pool.execute(sql, params);

    console.log("✅ Query executed successfully. Rows returned:", rows.length);

    return res.status(200).json({
      success: true,
      count: rows.length,
      page: pageNum,
      experts: rows
    });

  } catch (err) {
    console.error("❌ Database error:", err);
    return res.status(500).json({
      success: false,
      message: "Database error"
    });
  }
});


// Get single expert details by ID
router.get("/experts/:id", async (req, res) => {
  const { id } = req.params;

  console.log("📥 Incoming request to /experts/:id", id);

  try {
    // Fetch expert details with user info
    const [expertRows] = await pool.execute(
      `
      SELECT 
        e.expert_id, e.user_id, e.about, e.skills, e.education, e.experience, e.hourly_rate,
        u.official_name, u.profile_image_url, u.username
      FROM experts e
      JOIN user_kyc u ON e.user_id = u.user_id
      WHERE e.expert_id = ?
      `,
      [id]
    );

    if (expertRows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Expert not found"
      });
    }

    const expert = expertRows[0];

    // Fetch expert bookings (if you want to show calendar availability too)
    
    

    return res.status(200).json({
      success: true,
      expert,
      
    });
  } catch (err) {
    console.error("❌ Database error:", err);
    return res.status(500).json({
      success: false,
      message: "Database error"
    });
  }
});



// Book an expert
// Book expert
router.post("/experts/:id/book", async (req, res) => {
  const { user_id, booking_date, time_slot, notes } = req.body;
  const expert_id = req.params.id;

  if (!user_id || !booking_date || !time_slot) {
    return res.status(400).json({ success: false, message: "Missing required fields" });
  }

  try {
    const sql = `
      INSERT INTO expert_bookings (expert_id, user_id, booking_date, time_slot, notes, status)
      VALUES (?, ?, ?, ?, ?, 'pending')
    `;
    const [result] = await pool.execute(sql, [expert_id, user_id, booking_date, time_slot, notes || null]);

    res.json({ success: true, booking_id: result.insertId, message: "Booking created, pending confirmation" });
  } catch (err) {
    console.error("Booking error:", err);
    res.status(500).json({ success: false, message: "Booking failed" });
  }
});

// Confirm booking
router.put("/bookings/:id/confirm", async (req, res) => {
  try {
    const [result] = await pool.execute(
      "UPDATE expert_bookings SET status = 'confirmed' WHERE booking_id = ?",
      [req.params.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: "Booking not found" });
    }

    res.json({ success: true, message: "Booking confirmed" });
  } catch (err) {
    console.error("Confirm error:", err);
    res.status(500).json({ success: false, message: "Error confirming booking" });
  }
});

// Cancel booking
router.put("/bookings/:id/cancel", async (req, res) => {
  try {
    const [result] = await pool.execute(
      "UPDATE expert_bookings SET status = 'cancelled' WHERE booking_id = ?",
      [req.params.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: "Booking not found" });
    }

    res.json({ success: true, message: "Booking cancelled" });
  } catch (err) {
    console.error("Cancel error:", err);
    res.status(500).json({ success: false, message: "Error cancelling booking" });
  }
});

// Get all bookings for an expert
router.get("/experts/:id/bookings", async (req, res) => {
  const expert_id = req.params.id;

  try {
    const sql = `
      SELECT 
        eb.booking_id,
        eb.user_id,
        eb.booking_date,
        eb.time_slot,
        eb.status,
        eb.notes,
        eb.created_at,
        eb.updated_at,
        u.official_name AS user_name,
        u.profile_image_url AS user_profile_pic
      FROM expert_bookings eb
      JOIN user_kyc u ON eb.user_id = u.user_id
      WHERE eb.expert_id = ?
      ORDER BY eb.booking_date ASC, eb.time_slot ASC
    `;

    const [rows] = await pool.query(sql, [expert_id]);

    res.json({ success: true, bookings: rows });
  } catch (err) {
    console.error("❌ Error fetching expert bookings:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});


// 📌 Fetch bookings by expert_id and user_id
router.get("/bookings", async (req, res) => {
  try {
    const { expert_id, user_id } = req.query;

    console.log("📥 Incoming request for /bookings");
    console.log("➡️ Query params:", { expert_id, user_id });

    if (!expert_id || !user_id) {
      console.warn("⚠️ Missing expert_id or user_id in query");
      return res
        .status(400)
        .json({ success: false, message: "expert_id and user_id are required" });
    }

    const query = `
      SELECT 
        booking_id,
        expert_id,
        user_id,
        booking_date,
        time_slot,
        status,
        notes,
        created_at,
        updated_at
      FROM expert_bookings
      WHERE expert_id = ? AND user_id = ?
      ORDER BY booking_date DESC, time_slot ASC
    `;

    console.log("📝 SQL Query:", query);
    console.log("📝 SQL Params:", [expert_id, user_id]);

    const [rows] = await pool.query(query, [expert_id, user_id]);

    console.log("✅ Query executed successfully");
    console.log("📊 Returned rows:", rows);

    res.json({ success: true, bookings: rows });
  } catch (err) {
    console.error("❌ Error fetching bookings:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});


router.get("/expert", async (req, res) => {
  try {
    const { user_id } = req.query;

    console.log("📥 Incoming request for /expert");
    console.log("➡️ Query params:", { user_id });

    if (!user_id) {
      console.warn("⚠️ Missing user_id in query");
      return res
        .status(400)
        .json({ success: false, message: "user_id is required" });
    }

    const query = `
      SELECT 
        expert_id,
        user_id,
        about,
        skills,
        education,
        experience,
        hourly_rate,
        created_at,
        updated_at
      FROM experts
      WHERE user_id = ?
    `;

    console.log("📝 SQL Query:", query);
    console.log("📝 SQL Params:", [user_id]);

    const [rows] = await pool.query(query, [user_id]);

    console.log("✅ Query executed successfully");
    console.log("📊 Returned rows:", rows);

    if (rows.length === 0) {
      return res.json({ success: false, message: "No expert found for this user_id" });
    }

    res.json({ success: true, expert: rows[0] });
  } catch (err) {
    console.error("❌ Error fetching expert:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});



// ✅ Route to follow a user
router.post("/follow", async (req, res) => {
  try {
    const { follower_id, following_id } = req.body;

    // 1. Log incoming request details
    console.log("📥 Incoming POST request to /follow");
    console.log(`➡️ Request Body: { follower_id: ${follower_id}, following_id: ${following_id} }`);

    // 2. Validate input
    if (!follower_id || !following_id) {
      console.warn("⚠️ Validation Failed: Missing 'follower_id' or 'following_id'.");
      return res.status(400).json({
        success: false,
        message: "follower_id and following_id are required",
      });
    }

    if (follower_id === following_id) {
      console.warn("⚠️ Validation Failed: User attempting to follow themselves.");
      return res.status(400).json({
        success: false,
        message: "User cannot follow themselves",
      });
    }

    // 3. Check for existing follow relationship
    console.log(`🔍 Checking if user ${follower_id} is already following user ${following_id}.`);
    const checkQuery = `
      SELECT * FROM user_follows
      WHERE follower_id = ? AND following_id = ?
    `;
    const [existing] = await pool.query(checkQuery, [follower_id, following_id]);

    if (existing.length > 0) {
      console.warn(`⚠️ Conflict (409): User ${follower_id} is already following user ${following_id}.`);
      return res.status(409).json({
        success: false,
        message: "Already following this user",
      });
    }

    // 4. Insert new follow relationship
    console.log(`💾 Inserting new follow relationship: ${follower_id} -> ${following_id}.`);
    const insertQuery = `
      INSERT INTO user_follows (follower_id, following_id, followed_at)
      VALUES (?, ?, NOW())
    `;
    await pool.query(insertQuery, [follower_id, following_id]);

    // 5. Log success and send response
    console.log(`✅ Success (200): Follow relationship created for users ${follower_id} and ${following_id}.`);
    res.json({ success: true, message: "Follow added successfully" });
  } catch (err) {
    // 6. Log database or server errors
    console.error("❌ Fatal Error (500): Could not add follow relationship.", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

router.get("/following/:userId", async (req, res) => {
  try {
    const { userId } = req.params;

    console.log(`📥 Incoming GET request for the following list of userId: ${userId}`);

    if (!userId) {
      console.warn("⚠️ Validation Failed: Missing userId in request parameters.");
      return res.status(400).json({
        success: false,
        message: "User ID is required.",
      });
    }

    // --- Query: Get actual following list ---
    const queryFollowing = `
      SELECT
        uf.following_id,
        uf.followed_at,
        u.official_name,
        u.username,
        u.profile_image_url
      FROM user_follows uf
      JOIN user_kyc u ON uf.following_id = u.user_id
      WHERE uf.follower_id = ?
      ORDER BY uf.followed_at DESC
    `;

    const [followingRows] = await pool.query(queryFollowing, [userId]);

    console.log(`✅ Found ${followingRows.length} users followed by userId: ${userId}`);

    // --- Query: Get recommended users ---
    const queryRecommended = `
      SELECT 
        u.user_id,
        u.official_name,
        u.username,
        u.profile_image_url
      FROM user_kyc u
      WHERE u.user_id != ?  -- exclude self
      AND u.user_id NOT IN (
        SELECT following_id FROM user_follows WHERE follower_id = ?
      ) -- exclude already followed
      ORDER BY RAND()
      LIMIT 6
    `;

    const [recommendedRows] = await pool.query(queryRecommended, [userId, userId]);

    // Add a flag so frontend can differentiate
    const recommendedUsers = recommendedRows.map(user => ({
      ...user,
      recommended: true,
    }));

    // Merge both
    const responseData = [...followingRows, ...recommendedUsers];

    res.status(200).json({
      success: true,
      following: responseData,
    });
  } catch (err) {
    console.error("❌ Error fetching following list:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});


router.post('/add-message', async (req, res) => {
    const { sender_id, receiver_id, chat_text } = req.body;

    console.log('Received request body:', req.body);

    if (!sender_id || !receiver_id || !chat_text) {
        console.log('Missing required fields:', { sender_id, receiver_id, chat_text });
        return res.status(400).json({ error: 'Missing required fields: sender_id, receiver_id, or chat_text.' });
    }

    try {
        const sql = 'INSERT INTO chats (sender_id, receiver_id, chat_text) VALUES (?, ?, ?)';
        console.log('Executing SQL:', sql, [sender_id, receiver_id, chat_text]);

        await pool.execute(sql, [sender_id, receiver_id, chat_text]);

        console.log('Message added successfully for sender_id:', sender_id, 'receiver_id:', receiver_id);
        res.status(201).json({ message: 'Message added successfully.' });
    } catch (error) {
        console.error('Error adding message:', error);
        res.status(500).json({ error: 'Failed to add message.' });
    }
});

// --- API Endpoint to Fetch Initial Messages ---
// This GET route fetches the latest 20 messages for a specific chat.
router.get('/messages', async (req, res) => {
    const { sender_id, receiver_id } = req.query;

    if (!sender_id || !receiver_id) {
        return res.status(400).json({ error: 'Missing required fields: sender_id or receiver_id.' });
    }

    try {
        const sql = `
            SELECT id, sender_id, receiver_id, chat_text, timestamp 
            FROM chats 
            WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
            ORDER BY id DESC
            LIMIT 20
        `;
        
        const [rows] = await pool.execute(sql, [sender_id, receiver_id, receiver_id, sender_id]);
        
        // Return messages in chronological order (oldest first).
        const messages = rows.reverse();
        res.status(200).json({ messages });
    } catch (error) {
        console.error('Error fetching messages:', error);
        res.status(500).json({ error: 'Failed to fetch messages.' });
    }
});

// --- API Endpoint to Fetch Older Messages for Pagination ---
// This GET route fetches 20 older messages for a specific chat, given the last message ID.
router.get('/messages/more', async (req, res) => {
    const { sender_id, receiver_id, last_message_id } = req.query;

    if (!sender_id || !receiver_id || !last_message_id) {
        return res.status(400).json({ error: 'Missing required fields.' });
    }

    try {
        const sql = `
            SELECT id, sender_id, receiver_id, chat_text, timestamp 
            FROM chats 
            WHERE ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)) 
            AND id < ?
            ORDER BY id DESC
            LIMIT 20
        `;
        
        const [rows] = await pool.execute(sql, [sender_id, receiver_id, receiver_id, sender_id, last_message_id]);
        
        // Return messages in chronological order (oldest first).
        const messages = rows.reverse();
        res.status(200).json({ messages });
    } catch (error) {
        console.error('Error fetching older messages:', error);
        res.status(500).json({ error: 'Failed to fetch older messages.' });
    }
});


router.get('/user-chats/:userId', async (req, res) => {
    const userStringId = req.params.userId;
    console.log(`Received request for user ID: ${userStringId}`);

    try {
        // ✅ Directly use the string user_id
        const [userRows] = await pool.execute(
            `SELECT user_id FROM user_kyc WHERE user_id = ?`,
            [userStringId]
        );

        if (userRows.length === 0) {
            console.error(`Error: User '${userStringId}' not found in user_kyc table.`);
            return res.status(404).json({ error: 'User not found.' });
        }

        // ✅ No parseInt — keep it as string
        const userId = userRows[0].user_id;
        console.log(`Found matching user ID: ${userId}`);

        const sql = `
            SELECT
                CASE
                    WHEN t1.sender_id = ? THEN t2.user_id
                    ELSE t3.user_id
                END AS partner_id,
                CASE
                    WHEN t1.sender_id = ? THEN t2.username
                    ELSE t3.username
                END AS partner_name,
                CASE
                    WHEN t1.sender_id = ? THEN t2.profile_image_url
                    ELSE t3.profile_image_url
                END AS partner_profile_picture,
                t1.chat_text AS last_message_text,
                t1.timestamp AS last_message_time
            FROM chats t1
            JOIN (
                SELECT MAX(id) AS latest_message_id
                FROM chats
                WHERE sender_id = ? OR receiver_id = ?
                GROUP BY
                    CASE
                        WHEN sender_id = ? THEN receiver_id
                        ELSE sender_id
                    END
            ) t4 ON t1.id = t4.latest_message_id
            LEFT JOIN user_kyc t2 ON t1.receiver_id = t2.user_id
            LEFT JOIN user_kyc t3 ON t1.sender_id = t3.user_id
            ORDER BY t1.timestamp DESC;
        `;

        console.log('Executing SQL Query with params:', [
            userId, userId, userId,
            userId, userId, userId
        ]);

        const [rows] = await pool.execute(sql, [
            userId, userId, userId,
            userId, userId, userId
        ]);

        console.log(`Fetched ${rows.length} chat partners.`);

        // Filter out self
        const chatPartners = rows.filter(chat => chat.partner_id !== userId);

        res.status(200).json({ chatPartners });
    } catch (error) {
        console.error('Error fetching chat partners:', error);
        res.status(500).json({ error: 'Failed to fetch chat partners.' });
    }
});

router.post('/community-chats', async (req, res) => {
    const { sender_id, chat_text, community_tag } = req.body;

    // Log the request body for debugging
    console.log('Received POST request to add a community chat message:', req.body);

    // Validate request body
    if (!sender_id || !chat_text || !community_tag) {
        console.error('Error: Missing required fields in request body.');
        return res.status(400).json({ error: 'Sender ID, chat text, and community tag are required.' });
    }

    // Check if the community tag is a valid ENUM value
    const validTags = ['tech', 'health', 'gaming', 'travel', 'Edtech', 'ai'];
    if (!validTags.includes(community_tag)) {
        console.error(`Error: Invalid community tag provided: ${community_tag}`);
        return res.status(400).json({ error: 'Invalid community tag.' });
    }

    try {
        const sql = `
            INSERT INTO community_chats (sender_id, chat_text, community_tag)
            VALUES (?, ?, ?);
        `;

        // Log the query and parameters
        console.log('Executing SQL INSERT query with parameters:', [sender_id, chat_text, community_tag]);

        const [result] = await pool.execute(sql, [sender_id, chat_text, community_tag]);

        console.log(`Message successfully added with ID: ${result.insertId}`);
        res.status(201).json({ message: 'Message added successfully!', messageId: result.insertId });

    } catch (error) {
        console.error('Error adding community chat message:', error);
        res.status(500).json({ error: 'Failed to add message to community chat.' });
    }
});

router.get('/community-chats/messages', async (req, res) => {
    const { community_tag } = req.query;

    if (!community_tag) {
        return res.status(400).json({ error: 'Community tag is required.' });
    }

    try {
        const query = `
            SELECT 
                c.id,
                c.sender_id,
                c.chat_text,
                c.community_tag,
                c.timestamp,
                u.profile_image_url
            FROM community_chats c
            LEFT JOIN user_kyc u ON c.sender_id = u.user_id
            WHERE c.community_tag = ?
            ORDER BY c.timestamp ASC;
        `;
        
        const [rows] = await pool.execute(query, [community_tag]);

        // Optional: you can map rows to ensure profile_image_url is null-safe
        const messages = rows.map(row => ({
            id: row.id,
            sender_id: row.sender_id,
            chat_text: row.chat_text,
            community_tag: row.community_tag,
            timestamp: row.timestamp,
            sender_profile: row.profile_image_url || null,
        }));

        res.status(200).json({ messages });
    } catch (err) {
        console.error('❌ Error fetching community messages:', err);
        res.status(500).json({ error: 'Failed to fetch messages.' });
    }
});



router.get('/user/:user_id', async (req, res) => {
    const { user_id } = req.params;

    if (!user_id) {
        return res.status(400).json({ error: 'User ID is required.' });
    }

    try {
        // Query 1: Fetch user KYC details
        const userQuery = `
            SELECT official_name, username, address, linkedin_id, links, bio, role, profile_image_url, phone_email
            FROM user_kyc
            WHERE user_id = ?;
        `;
        const [userRows] = await pool.execute(userQuery, [user_id]);

        if (userRows.length === 0) {
            return res.status(404).json({ error: 'User not found.' });
        }

        const user = userRows[0];

        // Query 2: Count the number of followers
        const followersQuery = `
            SELECT COUNT(*) AS follower_count
            FROM user_follows
            WHERE following_id = ?;
        `;
        const [followersRows] = await pool.execute(followersQuery, [user_id]);
        
        const followerCount = followersRows[0].follower_count;

        // Combine the results and send the response
        res.status(200).json({
            user: {
                ...user,
                follower_count: followerCount,
            },
        });

    } catch (err) {
        console.error('Error fetching user details:', err);
        res.status(500).json({ error: 'Failed to fetch user details.' });
    }
});

router.get("/feed/followed-users/:userId", async (req, res) => {
  try {
    const userId = req.params.userId;
    const page = parseInt(req.query.page) || 1; // default = page 1
    const limit = 10;
    const offset = (page - 1) * limit;

    if (!userId) {
      console.warn("⚠️ Missing userId in request params");
      return res
        .status(400)
        .json({ success: false, message: "User ID is required." });
    }

    console.log(`📥 Fetching feed for userId=${userId}, page=${page}`);

    // --- Query for followed users' posts ---
    const followedQuery = `
      SELECT
        p.post_id,
        p.title,
        p.description,
        p.image_urls,
        p.keywords,
        COALESCE(l.like_count, 0) AS likes,       -- Replaces p.likes with the calculated count
        COALESCE(c.comment_count, 0) AS comments, -- Replaces p.comments with the calculated count
        p.views,
        p.created_at,
        u.official_name AS user_name,
        u.profile_image_url AS profile_pic_url
      FROM posts p
      JOIN user_kyc u ON p.posted_by = u.user_id
      
      -- LEFT JOIN to count likes
      LEFT JOIN (
          SELECT post_id, COUNT(like_id) AS like_count
          FROM likes
          GROUP BY post_id
      ) l ON p.post_id = l.post_id
      
      -- LEFT JOIN to count comments
      LEFT JOIN (
          SELECT post_id, COUNT(comment_id) AS comment_count
          FROM comments
          GROUP BY post_id
      ) c ON p.post_id = c.post_id
      
      WHERE p.posted_by IN (
        SELECT following_id
        FROM user_follows
        WHERE follower_id = ?
      )
      ORDER BY p.created_at DESC
      LIMIT ? OFFSET ?;
    `;

    const [followedRows] = await pool.query(followedQuery, [
      userId,
      limit,
      offset,
    ]);

    console.log(`✅ Followed posts fetched: ${followedRows.length}`);

    // --- Collect all keywords from followed posts (Rest of logic remains unchanged) ---
    let followedKeywords = [];
    followedRows.forEach((row) => {
      if (row.keywords) {
        try {
          if (typeof row.keywords === "string") {
            const parsed = JSON.parse(row.keywords);
            followedKeywords.push(...(Array.isArray(parsed) ? parsed : [parsed]));
          } else if (Array.isArray(row.keywords)) {
            followedKeywords.push(...row.keywords);
          } else {
            followedKeywords.push(String(row.keywords));
          }
        } catch (e) {
          console.warn("⚠️ Keywords not JSON, splitting by comma:", row.keywords);
          if (typeof row.keywords === "string") {
            followedKeywords.push(...row.keywords.split(",").map((k) => k.trim()));
          } else {
            followedKeywords.push(String(row.keywords));
          }
        }
      }
    });
    followedKeywords = [...new Set(followedKeywords)];
    console.log(`📊 Collected keywords from followed posts:`, followedKeywords);

    // --- Query for recommended posts ---
    let recommendedQuery;
    let queryParams;

    // Base SELECT statement with COUNT logic
    const baseSelect = `
        p.post_id,
        p.title,
        p.description,
        p.image_urls,
        p.keywords,
        COALESCE(l.like_count, 0) AS likes,       -- Replaces p.likes with the calculated count
        COALESCE(c.comment_count, 0) AS comments, -- Replaces p.comments with the calculated count
        p.views,
        p.created_at,
        u.official_name AS user_name,
        u.profile_image_url AS profile_pic_url
      FROM posts p
      JOIN user_kyc u ON p.posted_by = u.user_id
      
      -- LEFT JOIN to count likes
      LEFT JOIN (
          SELECT post_id, COUNT(like_id) AS like_count
          FROM likes
          GROUP BY post_id
      ) l ON p.post_id = l.post_id
      
      -- LEFT JOIN to count comments
      LEFT JOIN (
          SELECT post_id, COUNT(comment_id) AS comment_count
          FROM comments
          GROUP BY post_id
      ) c ON p.post_id = c.post_id
    `;


    if (followedKeywords.length > 0) {
      const keywordConditions = followedKeywords
        .map(() => "JSON_CONTAINS(p.keywords, ?)")
        .join(" OR ");

      recommendedQuery = `
        SELECT
          ${baseSelect}
        WHERE p.posted_by NOT IN (
          SELECT following_id
          FROM user_follows
          WHERE follower_id = ?
        )
        AND p.posted_by != ?
        AND (${keywordConditions})
        ORDER BY p.created_at DESC
        LIMIT ? OFFSET ?;
      `;

      queryParams = [
        userId,
        userId,
        ...followedKeywords.map((kw) => JSON.stringify(kw)),
        limit,
        offset,
      ];

      console.log("🔍 Recommended query with keywords");
    } else {
      recommendedQuery = `
        SELECT
          ${baseSelect}
        WHERE p.posted_by NOT IN (
          SELECT following_id
          FROM user_follows
          WHERE follower_id = ?
        )
        AND p.posted_by != ?
        ORDER BY p.created_at DESC
        LIMIT ? OFFSET ?;
      `;

      queryParams = [userId, userId, limit, offset];
      console.log("🔍 Recommended query without keywords (fallback)");
    }

    const [recommendedRows] = await pool.query(recommendedQuery, queryParams);
    console.log(`✅ Recommended posts fetched: ${recommendedRows.length}`);

    // --- Parser helper (Logic remains unchanged) ---
    const parsePosts = (rows) =>
      rows.map((row) => {
        let imageUrls = [];
        let keywords = [];

        // ---- Parse image_urls ----
        if (row.image_urls) {
          try {
            if (typeof row.image_urls === "string") {
              const parsed = JSON.parse(row.image_urls);
              imageUrls = Array.isArray(parsed) ? parsed : [parsed];
            } else if (Array.isArray(row.image_urls)) {
              imageUrls = row.image_urls;
            } else {
              imageUrls = [String(row.image_urls)];
            }
          } catch (e) {
            console.warn("⚠️ image_urls not JSON, fallback:", row.image_urls);
            imageUrls =
              typeof row.image_urls === "string" && row.image_urls.includes(",")
                ? row.image_urls.split(",").map((url) => url.trim())
                : [String(row.image_urls)];
          }
        }

        // ---- Parse keywords ----
        if (row.keywords) {
          try {
            if (typeof row.keywords === "string") {
              const parsed = JSON.parse(row.keywords);
              keywords = Array.isArray(parsed) ? parsed : [parsed];
            } else if (Array.isArray(row.keywords)) {
              keywords = row.keywords;
            } else {
              keywords = [String(row.keywords)];
            }
          } catch (e) {
            console.warn("⚠️ keywords not JSON, fallback:", row.keywords);
            keywords =
              typeof row.keywords === "string" && row.keywords.includes(",")
                ? row.keywords.split(",").map((k) => k.trim())
                : [String(row.keywords)];
          }
        }

        return {
          ...row,
          image_urls: imageUrls,
          keywords: keywords,
        };
      });

    // --- Parse & merge both sets ---
    const posts = [...parsePosts(followedRows), ...parsePosts(recommendedRows)];

    // --- Print full returned data ---
    console.log("📥 All Posts Data:", JSON.stringify(posts, null, 2));

    console.log("📦 Returning merged feed response");

    res.json({
      success: true,
      page,
      limit,
      posts,
    });
  } catch (err) {
    console.error("❌ Error fetching feed:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});
router.post('/comments', async (req, res) => {
    const { post_id, comment_by, comment_text } = req.body;

    // Validate that all required fields are present
    if (!post_id || !comment_by || !comment_text) {
        console.log('Error: 400 Bad Request. Missing required fields in comment post.', { post_id, comment_by, comment_text });
        return res.status(400).json({ error: 'Post ID, commenter, and comment text are required.' });
    }

    try {
        const query = `
            INSERT INTO comments (post_id, comment_by, comment_text)
            VALUES (?, ?, ?);
        `;

        const [result] = await pool.execute(query, [post_id, comment_by, comment_text]);
        console.log(`Success: Comment added with ID ${result.insertId} for post ${post_id}.`);

        res.status(201).json({ 
            message: 'Comment added successfully!', 
            commentId: result.insertId 
        });
    } catch (err) {
        console.error('Database Error: Failed to add comment.', { 
            error: err.message, 
            query_params: { post_id, comment_by, comment_text } 
        });
        res.status(500).json({ error: 'Failed to add comment.' });
    }
});

router.get('/posts/:postId/comments', async (req, res) => {
    const { postId } = req.params;

    try {
        const query = `
            SELECT 
                c.comment_id,
                c.comment_text,
                c.time_of_comment,
                u.username,
                u.profile_image_url
            FROM 
                comments c
            LEFT JOIN 
                user_kyc u ON c.comment_by = u.user_id
            WHERE 
                c.post_id = ?
            ORDER BY 
                c.time_of_comment DESC;
        `;
        
        const [rows] = await pool.execute(query, [postId]);

        console.log(`Success: Fetched ${rows.length} comments for post ${postId}.`);

        res.status(200).json({ comments: rows });
    } catch (err) {
        console.error('Database Error: Failed to fetch comments.', { 
            error: err.message, 
            query_params: { postId } 
        });
        res.status(500).json({ error: 'Failed to fetch comments.' });
    }
});


router.post('/saved_posts', async (req, res) => {
    const { post_id, user_id } = req.body;

    if (!post_id || !user_id) {
        return res.status(400).json({ error: 'Post ID and User ID are required.' });
    }

    try {
        // First, check if the post is already saved by this user
        const checkQuery = `
            SELECT saved_id FROM saved_posts
            WHERE post_id = ? AND user_id = ?;
        `;
        const [existing] = await pool.execute(checkQuery, [post_id, user_id]);

        if (existing.length > 0) {
            // Post is already saved
            return res.status(200).json({ 
                message: 'Post already saved.',
                saved: true
            });
        }

        // If not already saved, insert a new entry
        const insertQuery = `
            INSERT INTO saved_posts (post_id, user_id)
            VALUES (?, ?);
        `;
        await pool.execute(insertQuery, [post_id, user_id]);

        res.status(201).json({ 
            message: 'Post saved successfully.',
            saved: true
        });
    } catch (err) {
        console.error('Error saving post:', err);
        res.status(500).json({ error: 'Failed to save post.' });
    }
});


router.post('/likes', async (req, res) => {
    const { post_id, user_id } = req.body;

    if (!post_id || !user_id) {
        return res.status(400).json({ error: 'Post ID and User ID are required.' });
    }

    try {
        // Check if the user has already liked this post
        const checkQuery = `
            SELECT like_id FROM likes
            WHERE post_id = ? AND user_id = ?;
        `;
        const [existing] = await pool.execute(checkQuery, [post_id, user_id]);

        if (existing.length > 0) {
            // If a like exists, remove it (unlike)
            const deleteQuery = `
                DELETE FROM likes
                WHERE post_id = ? AND user_id = ?;
            `;
            await pool.execute(deleteQuery, [post_id, user_id]);
            
            return res.status(200).json({ 
                message: 'Post unliked successfully.',
                liked: false
            });
        } else {
            // If no like exists, add it (like)
            const insertQuery = `
                INSERT INTO likes (post_id, user_id)
                VALUES (?, ?);
            `;
            await pool.execute(insertQuery, [post_id, user_id]);

            return res.status(201).json({ 
                message: 'Post liked successfully.',
                liked: true
            });
        }
    } catch (err) {
        console.error('Error toggling like:', err);
        res.status(500).json({ error: 'Failed to toggle like.' });
    }
});

router.post('/views', async (req, res) => {
    const { post_id, user_id } = req.body;

    if (!post_id || !user_id) {
        return res.status(400).json({ error: 'Post ID and User ID are required.' });
    }

    try {
        // Check if the user has already viewed this post
        const checkQuery = `
            SELECT view_id FROM post_views
            WHERE post_id = ? AND user_id = ?;
        `;
        const [existing] = await pool.execute(checkQuery, [post_id, user_id]);

        if (existing.length > 0) {
            // Post has already been viewed by this user, so do nothing.
            return res.status(200).json({ message: 'View already logged.' });
        }

        // If not, insert a new view record
        const insertQuery = `
            INSERT INTO post_views (post_id, user_id)
            VALUES (?, ?);
        `;
        await pool.execute(insertQuery, [post_id, user_id]);

        res.status(201).json({ message: 'View logged successfully.' });
    } catch (err) {
        console.error('Error logging view:', err);
        res.status(500).json({ error: 'Failed to log view.' });
    }
});
// GET user links
router.get('/user-links', async (req, res) => {
  const { user_id } = req.query;
  if (!user_id) return res.status(400).json({ error: "user_id is required" });

  try {
    const [rows] = await pool.execute(
      "SELECT website, instagram, twitter, linkedin_id, links FROM user_kyc WHERE user_id = ?",
      [user_id]
    );

    if (rows.length === 0) return res.status(404).json({ error: "User not found" });

    let userLinks = rows[0];

    try {
      userLinks.links = userLinks.links ? JSON.parse(userLinks.links) : [];
      if (!Array.isArray(userLinks.links)) userLinks.links = [];
    } catch {
      userLinks.links = userLinks.links ? [userLinks.links] : [];
    }

    res.json({ data: userLinks });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST update links
router.post('/user-links', async (req, res) => {
  const { user_id, website, instagram, twitter, linkedin_id, links } = req.body;
  console.log("Incoming /user-links body:", req.body);

  if (!user_id) return res.status(400).json({ error: "user_id is required" });

  try {
    const [rows] = await pool.execute(
      "SELECT website, instagram, twitter, linkedin_id, links FROM user_kyc WHERE user_id = ?",
      [user_id]
    );

    if (rows.length === 0) return res.status(404).json({ error: "User not found" });

    let user = rows[0];

    // Safe parse existing links
    let existingLinks;
    try {
      existingLinks = user.links ? JSON.parse(user.links) : [];
      if (!Array.isArray(existingLinks)) existingLinks = [];
    } catch {
      existingLinks = user.links ? [user.links] : [];
    }

    // Ensure 'links' is an array
    const updatedLinks = Array.isArray(links) ? links : existingLinks;

    await pool.execute(
      `UPDATE user_kyc SET website=?, instagram=?, twitter=?, linkedin_id=?, links=? WHERE user_id=?`,
      [
        website !== undefined ? website : user.website,
        instagram !== undefined ? instagram : user.instagram,
        twitter !== undefined ? twitter : user.twitter,
        linkedin_id !== undefined ? linkedin_id : user.linkedin_id,
        JSON.stringify(updatedLinks),
        user_id
      ]
    );

    res.json({
      success: true,
      message: "Links updated successfully",
      data: {
        website: website ?? user.website,
        instagram: instagram ?? user.instagram,
        twitter: twitter ?? user.twitter,
        linkedin_id: linkedin_id ?? user.linkedin_id,
        links: updatedLinks,
      }
    });
  } catch (err) {
    console.error("Error updating /user-links:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});


//💕💕💕💕💕💕💕
// calling logic


import pkg from "agora-access-token";
const { RtcTokenBuilder, RtcRole } = pkg;



const APP_ID = '0c78dec5076c40e18104615ac798b3d8'; 
const APP_CERTIFICATE = 'b288edbb56144f45ac7cb1c92fcd9bc8'; 

// Function to generate a random channel ID
function generateRandomChannelId() {
    return `call_${uuidv4()}`; // Example: call_550e8400-e29b-41d4-a716-446655440000
}

// Function to generate an Agora Token
function generateAgoraToken(channelName, uid) {
    const role = RtcRole.PUBLISHER; 
    const expirationTimeInSeconds = 3600; // 1 hour token validity
    const currentTimestamp = Math.floor(Date.now() / 1000);
    const privilegeExpiredTs = currentTimestamp + expirationTimeInSeconds;

    const token = RtcTokenBuilder.buildTokenWithUid(
        APP_ID, 
        APP_CERTIFICATE, 
        channelName, 
        uid, 
        role, 
        privilegeExpiredTs
    );
    return token;
}

const generateUidFromUserId = (userId) => {
    let hash = 0;
    for (let i = 0; i < userId.length; i++) {
        const char = userId.charCodeAt(i);
        // Simple string hash function to generate a 32-bit integer
        hash = (hash << 5) - hash + char;
        hash |= 0; // Convert to 32bit integer
    }
    // Return a positive, non-zero integer. If hash is 0, return 1 instead.
    return Math.abs(hash) || 1;
};

// Assuming 'router' is an Express.js Router instance
router.post("/send-call", async (req, res) => {
    const { callerId, calleeUserId, callType } = req.body;

    // Input validation (highly recommended)
    if (!callerId || !calleeUserId || !callType) {
        return res.status(400).json({ message: "Missing required fields: callerId, calleeUserId, or callType" });
    }

    console.log("📞 /send-call called with:", { callerId, calleeUserId, callType });

    try {
        // 1. Get Callee's FCM Token
        const connection = await pool.getConnection();
        const [rows] = await connection.query(
            "SELECT fcm_token FROM user_tokens WHERE user_id = ?",
            [calleeUserId]
        );
        connection.release();

        if (!rows || rows.length === 0) {
            return res.status(404).json({ message: "FCM token for callee not found" });
        }
        const fcmToken = rows[0].fcm_token;

        // 2. Generate Random Agora Channel and UNIQUE UIDs/Tokens
        const channelName = generateRandomChannelId();
        
        // FIX: Generate unique, persistent UIDs based on user's string ID
        const calleeUid = generateUidFromUserId(calleeUserId);
        const callerUid = generateUidFromUserId(callerId); 

        // Generate tokens using the unique, non-conflicting UIDs
        const calleeToken = generateAgoraToken(channelName, calleeUid);
        const callerToken = generateAgoraToken(channelName, callerUid);

        // 3. Build and Send FCM message to Callee (Callee gets their UID/Token)
        const message = {
            token: fcmToken,
            data: {
                type: "incoming_call",
                callerId,
                calleeId: calleeUserId, // Include calleeId for client-side confirmation
                callType,
                channelName, 
                agoraToken: calleeToken, 
                agoraUid: calleeUid.toString(), // Callee's unique UID
                timestamp: Date.now().toString(),
            },
            notification: {
                title: "Incoming Call",
                body: `User ${callerId} is calling you (${callType})`,
            },
            android: {
                priority: "high",
                notification: {
                    channelId: "call_channel",
                    sound: "ring",
                    clickAction: "FLUTTER_NOTIFICATION_CLICK",
                },
            },
        };

        const response = await admin.messaging().send(message);
        console.log("✅ Call notification sent successfully. Response:", response);

        // 4. Return Channel/Token for the Caller to join immediately (Caller gets their UID/Token)
        return res.status(200).json({ 
            success: true, 
            channelName: channelName, 
            agoraToken: callerToken,
            agoraUid: callerUid.toString(), // Caller's unique UID
            response
        });

    } catch (err) {
        console.error("❌ Error sending call notification:", err);
        return res.status(500).json({ success: false, error: err.message });
    }
});


router.get("/saved-posts/:userId", async (req, res) => {
  const userId = req.params.userId;
  const page = parseInt(req.query.page) || 0; // default page 0
  const limit = 10;
  const offset = page * limit;

  try {
    const [rows] = await pool.query(
      `SELECT 
         p.post_id,
         p.title,
         p.description,
         p.image_urls,
         p.keywords,
         p.posted_by,
         p.created_at,
         u.official_name,
         u.username,
         u.profile_image_url,
         IFNULL(l.likes_count, 0) AS likes_count,
         IFNULL(c.comments_count, 0) AS comments_count
       FROM saved_posts sp
       JOIN posts p ON sp.post_id = p.post_id
       JOIN user_kyc u ON p.posted_by = u.user_id
       LEFT JOIN (
           SELECT post_id, COUNT(*) AS likes_count
           FROM likes
           GROUP BY post_id
       ) l ON p.post_id = l.post_id
       LEFT JOIN (
           SELECT post_id, COUNT(*) AS comments_count
           FROM comments
           GROUP BY post_id
       ) c ON p.post_id = c.post_id
       WHERE sp.user_id = ?
       ORDER BY sp.saved_at DESC
       LIMIT ? OFFSET ?`,
      [userId, limit, offset]
    );

    res.json({
      success: true,
      page,
      per_page: limit,
      posts: rows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// ✅ Safe parser function for arrays
function safeParseArray(value, label = "Array") {
  if (!value) return [];

  try {
    // If it's already an array (from MySQL JSON column type)
    if (Array.isArray(value)) return value;

    // Try JSON parse
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed;
    return [];
  } catch (err) {
    console.warn(`⚠️ ${label} could not be parsed:`, value);

    // fallback: treat as CSV string
    if (typeof value === "string") {
      return value
        .replace(/^\[|\]$/g, "") // remove [ and ]
        .replace(/"/g, "") // remove quotes
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }

    return [];
  }
}

router.get("/user-startups/:ownerId", async (req, res) => {
  const { ownerId } = req.params;
  console.log(`📩 Incoming request to /user-startups with ownerId: ${ownerId}`);

  try {
    const [rows] = await pool.query(
      `SELECT startup_id, name, description, about, logo, document, industry, owner, skills, youtube, cofounders, created_at, project_stage, prototype_idea, pitch_deck 
       FROM startups 
       WHERE owner = ? 
       ORDER BY created_at DESC`,
      [ownerId]
    );

    console.log(`✅ Found startups: ${rows.length}`);

    // Process each startup
    const startups = await Promise.all(
      rows.map(async (startup) => {
        console.log(`📝 Processing startup: ${startup.startup_id}`);

        // Parse arrays safely
        const skills = safeParseArray(startup.skills, "Skills");
        const cofounderIds = safeParseArray(startup.cofounders, "Cofounders");

        console.log("👥 Cofounder IDs:", cofounderIds);

        // Fetch owner profile
        const [ownerRows] = await pool.query(
          `SELECT user_id, official_name, username, profile_image_url 
           FROM user_kyc 
           WHERE user_id = ?`,
          [startup.owner]
        );
        const ownerProfile = ownerRows[0] || null;
        console.log("👤 Owner profile:", ownerProfile);

        // Fetch cofounders profiles (if any)
        let cofounderProfiles = [];
        if (cofounderIds.length > 0) {
          console.log("🔍 Fetching cofounder profiles for:", cofounderIds);
          const [cfRows] = await pool.query(
            `SELECT user_id, official_name, username, profile_image_url 
             FROM user_kyc 
             WHERE user_id IN (?)`,
            [cofounderIds]
          );
          cofounderProfiles = cfRows;
        }
        console.log("👥 Cofounder profiles:", cofounderProfiles);

        return {
          ...startup,
          skills,
          cofounders: cofounderIds,
          owner_profile: ownerProfile,
          cofounders_profiles: cofounderProfiles,
        };
      })
    );

    const responsePayload = {
      success: true,
      owner: ownerId,
      startups,
    };

    // 🔥 Print exactly what is being sent to frontend
    console.log("📦 Final response payload:", JSON.stringify(responsePayload, null, 2));

    return res.status(200).json(responsePayload);
  } catch (err) {
    console.error("❌ Error fetching startups:", err);
    return res.status(500).json({ success: false, message: "Server Error" });
  }
});

router.get("/:id", async (req, res) => {
  const { id } = req.params;

  try {
    const [rows] = await pool.query(
      `SELECT username, profile_image_url, role, official_name 
       FROM user_kyc 
       WHERE user_id = ?`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: "User not found" });
    }

    res.json(rows[0]);
  } catch (err) {
    console.error("Error fetching user:", err);
    res.status(500).json({ error: "Server error" });
  }
});

router.get("/followcheck", async (req, res) => {
  console.log('😎😎😎😎😎😎');
  const { follower_id, following_id } = req.query;

  console.log("🔍 Follow check request received:", { follower_id, following_id });

  if (!follower_id || !following_id) {
    console.warn("⚠️ Missing follower_id or following_id");
    return res.status(400).json({ error: "follower_id and following_id are required" });
  }

  try {
    const [rows] = await pool.query(
      `SELECT 1 FROM user_follows WHERE follower_id = ? AND following_id = ? LIMIT 1`,
      [follower_id, following_id]
    );

    console.log("📊 Query result:", rows);

    if (rows.length > 0) {
      console.log(`✅ User ${follower_id} is following ${following_id}`);
      return res.json({ isFollowing: true });
    } else {
      console.log(`❌ User ${follower_id} is NOT following ${following_id}`);
      return res.json({ isFollowing: false });
    }
  } catch (error) {
    console.error("💥 Error checking follow:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
});


router.post("/bookings", async (req, res) => {
  try {
    const { expert_id, user_id, booking_datetime, status, notes } = req.body;

    // Basic validation
    if (!expert_id || !user_id || !booking_datetime) {
      return res.status(400).json({ error: "expert_id, user_id, and booking_datetime are required" });
    }

    const [result] = await pool.query(
      `INSERT INTO expert_bookings 
        (expert_id, user_id, booking_datetime, status, notes) 
       VALUES (?, ?, ?, ?, ?)`,
      [
        expert_id,
        user_id,
        booking_datetime,   // Must be in format 'YYYY-MM-DD HH:MM:SS'
        status || "pending",
        notes || null
      ]
    );

    res.json({
      success: true,
      message: "Booking created successfully",
      booking_id: result.insertId,
      data: {
        expert_id,
        user_id,
        booking_datetime,
        status: status || "pending",
        notes: notes || null
      }
    });
  } catch (err) {
    console.error("Error creating booking:", err);
    res.status(500).json({ error: "Server error while creating booking" });
  }
});


export default router;
