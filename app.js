/**
 * app.js
 * YouTube Downloader - Only Best Quality Options (with sound + audio only + video only)
 * Author: Mohammad Sajib
 */
import express from "express";
import cors from "cors";
import compression from "compression";
import rateLimit from "express-rate-limit";
import { spawn, execSync } from "child_process";
import fs from "fs";
import path from "path";

const PORT = process.env.PORT || 6060;
const app = express();

app.use(cors());
app.use(compression());
app.use(express.json());

app.use(
  "/api",
  rateLimit({
    windowMs: 60 * 1000,
    max: 40,
    message: { error: "Too many requests, please try again later." },
  })
);

// ================= CHECK DEPENDENCIES =================
async function checkDependencies() {
  try {
    execSync("yt-dlp --version", { stdio: "ignore" });
    console.log("yt-dlp is installed ✅");
  } catch {
    console.log("yt-dlp not found. Installing...");
    execSync(
      "sudo curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp",
      { stdio: "inherit" }
    );
    execSync("sudo chmod +x /usr/local/bin/yt-dlp", { stdio: "inherit" });
    console.log("yt-dlp installed ✅");
  }

  try {
    execSync("ffmpeg -version", { stdio: "ignore" });
    console.log("ffmpeg is installed ✅");
  } catch {
    console.log("ffmpeg not found. Installing...");
    execSync("sudo apt update && sudo apt install -y ffmpeg", { stdio: "inherit" });
    console.log("ffmpeg installed ✅");
  }
}

await checkDependencies();

// ================= HELPERS =================
function validYoutube(url) {
  return /^(https?:\/\/)?(www\.)?(youtube\.com|youtu\.be)\//.test(url);
}

function formatFileSize(bytes) {
  if (!bytes) return "Unknown size";
  if (typeof bytes === "string") return bytes;
  const k = 1024;
  const sizes = ["Bytes", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

function formatDuration(seconds) {
  if (!seconds && seconds !== 0) return "Unknown";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function extractVideoId(url) {
  const match = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([^&\n?#]+)/);
  return match ? match[1] : null;
}

// ================= ROUTES =================
app.get("/", (req, res) => {
  const indexPath = path.join(process.cwd(), "index.html");
  if (fs.existsSync(indexPath)) return res.sendFile(indexPath);
  res.status(404).send("index.html not found");
});

app.get("/health", (req, res) => {
  res.json({ status: "ok", time: new Date() });
});

// ================= VIDEO INFO - ONLY 3 BEST FORMATS =================
app.post("/api/youtube/info", async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: "URL required" });
  if (!validYoutube(url)) return res.status(400).json({ error: "Invalid YouTube URL" });

  try {
    // Get metadata
    const meta = spawn("yt-dlp", ["-j", "--no-playlist", url]);
    let metaData = "";
    let errorData = "";
    meta.stdout.on("data", (d) => (metaData += d.toString()));
    meta.stderr.on("data", (d) => (errorData += d.toString()));

    await new Promise((resolve, reject) => {
      meta.on("close", (code) => {
        if (code !== 0) return reject(new Error(`Metadata failed: ${errorData}`));
        resolve();
      });
    });

    const json = JSON.parse(metaData.trim());

    // Get best direct URLs (with audio)
    const urls = spawn("yt-dlp", ["-f", "bv*+ba/best", "-g", "--no-playlist", url]);
    let urlsData = "";
    urls.stdout.on("data", (d) => (urlsData += d.toString()));
    await new Promise((resolve) => urls.on("close", resolve));

    const directUrls = urlsData.trim().split("\n").filter(Boolean);
    const videoUrl = directUrls[0] || null;
    const audioUrl = directUrls[1] || null;

    // Find best video-only, best audio-only, best combined
    const sortedVideoOnly = json.formats
      .filter(f => f.vcodec !== "none" && f.acodec === "none")
      .sort((a, b) => (b.height || 0) - (a.height || 0));

    const sortedAudioOnly = json.formats
      .filter(f => f.acodec !== "none" && f.vcodec === "none")
      .sort((a, b) => (b.abr || b.asr || 0) - (a.abr || a.asr || 0));

    const bestVideoOnly = sortedVideoOnly[0] ? {
      formatId: sortedVideoOnly[0].format_id,
      quality: `${sortedVideoOnly[0].height || "?"}p`,
      size: formatFileSize(sortedVideoOnly[0].filesize_approx || sortedVideoOnly[0].filesize),
      label: `${sortedVideoOnly[0].height || "?"}p Video Only (no sound)`,
      hasAudio: false
    } : null;

    const bestAudioOnly = sortedAudioOnly[0] ? {
      formatId: sortedAudioOnly[0].format_id,
      quality: sortedAudioOnly[0].format_note || `${Math.round((sortedAudioOnly[0].abr || sortedAudioOnly[0].asr || 0) / 1000)}kbps`,
      bitrate: sortedAudioOnly[0].abr ? `${Math.round(sortedAudioOnly[0].abr)}kbps` : "unknown",
      size: formatFileSize(sortedAudioOnly[0].filesize_approx || sortedAudioOnly[0].filesize),
      label: `Best Audio (${sortedAudioOnly[0].format_note || Math.round((sortedAudioOnly[0].abr || 0) / 1000)}kbps)`,
      hasAudio: true,
      isAudio: true
    } : null;

    const bestWithSound = {
      formatId: "bv*+ba/best",
      quality: json.height ? `${json.height}p` : "best",
      size: formatFileSize(json.filesize_approx || json.filesize),
      label: "Best Quality (Video + Audio)",
      hasAudio: true,
      isBest: true
    };

    const bestThumbnail = json.thumbnails?.sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url || json.thumbnail;

    res.json({
      video: {
        id: json.id,
        title: json.title?.trim(),
        description: json.description,
        channel: json.uploader,
        duration: json.duration,
        durationString: formatDuration(json.duration),
        views: json.view_count,
        thumbnail: bestThumbnail,
        webpageUrl: json.webpage_url,
      },
      formats: {
        bestWithSound,     // 1. Best with sound
        bestAudioOnly,     // 2. Best audio
        bestVideoOnly      // 3. Best video only (no sound)
      }
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch info", details: err.message });
  }
});

// ================= STREAM & DOWNLOAD =================
function createYtSpawn(res, url, formatId, isDownload = false, filename = null) {
  if (!validYoutube(url)) {
    res.status(400).json({ error: "Invalid YouTube URL" });
    return;
  }

  const safeFormat = formatId || "bv*+ba/best"; // default = best with sound
  const args = ["-f", safeFormat, "--no-playlist", "-o", "-", url];

  const yt = spawn("yt-dlp", args);

  if (isDownload && filename) {
    const safeName = filename.replace(/[^\w\s-]/gi, "_").trim() || "video";
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}.mp4"`);
  }

  res.setHeader("Content-Type", "video/mp4");
  res.setHeader("Cache-Control", "no-cache");

  yt.stdout.pipe(res);

  yt.stderr.on("data", (d) => { });

  yt.on("error", (err) => {
    if (!res.headersSent) res.status(500).json({ error: "Failed" });
  });

  yt.on("close", (code) => {
    if (code !== 0 && !res.headersSent) {
      res.status(500).json({ error: "Process failed" });
    }
  });
}

app.get("/api/stream", (req, res) => {
  const { url, formatId } = req.query;
  if (!url) return res.status(400).json({ error: "URL required" });
  createYtSpawn(res, url, formatId, false);
});

app.get("/api/download", (req, res) => {
  const { url, formatId, filename } = req.query;
  if (!url) return res.status(400).json({ error: "URL required" });
  createYtSpawn(res, url, formatId, true, filename);
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});