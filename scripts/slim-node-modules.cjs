const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const nm = path.join(root, "node_modules");

if (!fs.existsSync(nm)) process.exit(0);

let isGlibc = false;
try {
  isGlibc = Boolean(process.report && process.report.getReport().header.glibcVersionRuntime);
} catch {}

function walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === ".vite" && dir === nm) {
        fs.rmSync(full, { recursive: true, force: true });
        continue;
      }
      if (isGlibc && entry.name.endsWith("-linux-x64-musl")) {
        fs.rmSync(full, { recursive: true, force: true });
        continue;
      }
      walk(full);
    } else if (entry.name.endsWith(".map")) {
      try {
        fs.unlinkSync(full);
      } catch {}
    }
  }
}

walk(nm);

// Remove unused bundled demo/UMD/intermediate/emulator skin artifacts
const extraPaths = [
  "recharts/umd",
  "lucide-react/dist/umd",
  "hls.js/dist/hls-demo.js",
  "@firebase/firestore/dist/intermediate",
  "native-run/assets",
];
for (const rel of extraPaths) {
  try {
    fs.rmSync(path.join(nm, rel), { recursive: true, force: true });
  } catch {}
}
