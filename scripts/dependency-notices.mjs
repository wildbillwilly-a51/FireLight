import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

// Next's standalone trace follows runtime imports. Keep the notices from the
// corresponding npm directories as well, including Next's bundled modules.
const notices = /^(licen[cs]e|copying|copyright|notice)(?:[._-]|$)/i;
const source = "node_modules";
const standalone = ".next/standalone/node_modules";

function collect(relative, shippedDirectory) {
  const packageDirectory = path.join(source, relative);
  const destination = path.join("dependency-notices", relative);
  for (const file of readdirSync(packageDirectory, { withFileTypes: true })) {
    if (!file.isFile() || !notices.test(file.name)) continue;
    mkdirSync(destination, { recursive: true });
    copyFileSync(path.join(packageDirectory, file.name), path.join(destination, file.name));
  }
  for (const file of readdirSync(shippedDirectory, { withFileTypes: true })) {
    if (file.isDirectory()) {
      collect(path.join(relative, file.name), path.join(shippedDirectory, file.name));
    }
  }
}

collect("", standalone);
