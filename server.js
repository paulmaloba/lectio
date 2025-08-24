// server.js
// Simple Express server for the Unistudy prototype.
// - Stores uploaded files in ./uploads
// - Stores metadata in metadata.json (simple JSON file for prototype)
// - Serves static files from ./public (put unistudy_patched.html there)
// - Endpoints:
//   POST   /upload           -> accepts multipart/form-data (file + metadata)
//   GET    /files            -> returns array of metadata
//   GET    /files/:id        -> serves file inline for preview
//   GET    /files/:id/download -> triggers download and increments counter
//   DELETE /files/:id        -> deletes file + metadata (admin)
// Usage:
//   npm init -y
//   npm install express multer cors
//   node server.js
//
// For development use nodemon:
//   npm install -D nodemon
//   npx nodemon server.js

const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const cors = require('cors');

const APP_PORT = process.env.PORT || 3000;
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const META_FILE = path.join(__dirname, 'metadata.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

// Ensure directories/files exist
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(PUBLIC_DIR)) fs.mkdirSync(PUBLIC_DIR, { recursive: true });
if (!fs.existsSync(META_FILE)) fs.writeFileSync(META_FILE, JSON.stringify([]), 'utf8');

const app = express();
app.use(cors()); // allow local testing from other origins if needed
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve frontend files from ./public
app.use(express.static(PUBLIC_DIR));

// Configure multer storage
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const id = Date.now().toString() + '-' + Math.random().toString(36).slice(2,9);
    const ext = path.extname(file.originalname) || '';
    const storedName = id + ext;
    // attach generated values to req for later metadata saving
    req._generatedId = id;
    req._storedName = storedName;
    cb(null, storedName);
  }
});

// File filter and limits: allow PDFs and images (png/jpg/jpeg)
const upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 }, // 100 MB limit
  fileFilter: (req, file, cb) => {
    const allowed = ['application/pdf', 'image/png', 'image/jpeg'];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new Error('Invalid file type. Allowed: PDF, PNG, JPG.'));
  }
}).single('file');

// Helper: read/write metadata.json
function readMeta() {
  try {
    const raw = fs.readFileSync(META_FILE, 'utf8');
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    console.error('Failed to read metadata:', e);
    return [];
  }
}
function writeMeta(meta) {
  try {
    fs.writeFileSync(META_FILE, JSON.stringify(meta, null, 2), 'utf8');
  } catch (e) {
    console.error('Failed to write metadata:', e);
  }
}

// POST /upload
app.post('/upload', (req, res) => {
  upload(req, res, (err) => {
    if (err) {
      console.error('Upload error:', err);
      return res.status(400).json({ success: false, message: err.message || 'Upload error' });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' });
    }

    // Build metadata record
    const id = req._generatedId;
    const record = {
      id,
      filename: req.file.originalname,
      storedName: req._storedName,
      mimetype: req.file.mimetype,
      size: req.file.size,
      uploader: req.body.uploader || 'anonymous',
      year: req.body.year || '',
      program: req.body.program || '',
      course: req.body.course || '',
      school: req.body.school || '',
      downloads: 0,
      createdAt: new Date().toISOString()
    };

    // Persist metadata
    const meta = readMeta();
    meta.push(record);
    writeMeta(meta);

    const previewUrl = `/files/${id}`;
    const downloadUrl = `/files/${id}/download`;
    return res.json({ success: true, file: record, previewUrl, downloadUrl });
  });
});

// GET /files -> list metadata
app.get('/files', (req, res) => {
  const meta = readMeta();
  // Return newest-first to match UI expectations
  res.json(meta.slice().reverse());
});

// GET /files/:id -> serve inline for preview
app.get('/files/:id', (req, res) => {
  const id = req.params.id;
  const meta = readMeta();
  const rec = meta.find(r => r.id === id);
  if (!rec) return res.status(404).send('Not found');
  const filePath = path.join(UPLOAD_DIR, rec.storedName);
  if (!fs.existsSync(filePath)) return res.status(404).send('File not found on disk');
  res.setHeader('Content-Disposition', `inline; filename="${rec.filename}"`);
  res.sendFile(filePath);
});

// GET /files/:id/download -> download and increment counter
app.get('/files/:id/download', (req, res) => {
  const id = req.params.id;
  const meta = readMeta();
  const idx = meta.findIndex(r => r.id === id);
  if (idx === -1) return res.status(404).send('Not found');
  const rec = meta[idx];
  const filePath = path.join(UPLOAD_DIR, rec.storedName);
  if (!fs.existsSync(filePath)) return res.status(404).send('File not found on disk');

  // increment counter and persist
  meta[idx].downloads = (meta[idx].downloads || 0) + 1;
  writeMeta(meta);

  res.download(filePath, rec.filename, (err) => {
    if (err) console.error('Download error:', err);
  });
});

// DELETE /files/:id -> delete file + metadata (admin)
app.delete('/files/:id', (req, res) => {
  const id = req.params.id;
  const meta = readMeta();
  const idx = meta.findIndex(r => r.id === id);
  if (idx === -1) return res.status(404).json({ success: false, message: 'Not found' });
  const rec = meta[idx];
  const filePath = path.join(UPLOAD_DIR, rec.storedName);
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (e) {
    console.error('Failed to delete file:', e);
  }
  meta.splice(idx, 1);
  writeMeta(meta);
  res.json({ success: true });
});

// Simple health endpoint
app.get('/_health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));

app.listen(APP_PORT, () => {
  console.log(`Unistudy server running on http://localhost:${APP_PORT}`);
  console.log(`Serving static files from ${PUBLIC_DIR}`);
});
