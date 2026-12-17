// Run with: pnpm images:placeholder, then pnpm images:sync.
// Writes the one shared placeholder pack used by every product whose own photo has not arrived
// (imageSource "placeholder"): assets/products/placeholder/pack.webp (1500 × 1500 on white, the
// size of the owner's pack photos) and cutout.webp (the same carton on transparent, cropped).
// A plain carton with the official Aarvion logo, unaltered (assets/brand/official/aarvion-logo.svg)
// and nothing else: no product name, strength, claim or invented pack text. The page shows the
// name and strength around it, and the seed gives each product its own alt text.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp, { type Sharp } from "sharp";

const SIZE = 1500;
const LOGO_WIDTH = 560;

/** A carton seen slightly from above: top face, front face and a soft floor shadow. */
function cartonSvg(background: "white" | "none"): string {
  const ground = background === "white" ? `<rect width="${SIZE}" height="${SIZE}" fill="#ffffff"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
  ${ground}
  <ellipse cx="750" cy="1085" rx="560" ry="40" fill="#1f3d2b" fill-opacity="0.10"/>
  <path d="M250 560 L330 470 L1250 470 L1170 560 Z" fill="#e2e6e4"/>
  <path d="M1170 560 L1250 470 L1250 980 L1170 1070 Z" fill="#cfd5d2"/>
  <rect x="250" y="560" width="920" height="510" rx="6" fill="#f4f6f5"/>
  <rect x="250" y="980" width="920" height="90" fill="#68c7a7" fill-opacity="0.35"/>
</svg>`;
}

async function render(background: "white" | "none", logo: Buffer): Promise<Sharp> {
  const mark = await sharp(logo, { density: 300 }).resize({ width: LOGO_WIDTH }).png().toBuffer();
  const { height = 0 } = await sharp(mark).metadata();
  return sharp(Buffer.from(cartonSvg(background))).composite([
    { input: mark, left: Math.round(710 - LOGO_WIDTH / 2), top: Math.round(770 - height / 2) },
  ]);
}

async function main(): Promise<void> {
  const root = process.cwd();
  const logo = await readFile(resolve(root, "assets/brand/official/aarvion-logo.svg"));
  const out = resolve(root, "assets/products/placeholder");
  await mkdir(out, { recursive: true });

  const pack = await (await render("white", logo)).flatten({ background: "#ffffff" }).webp({ quality: 85 }).toBuffer();
  await writeFile(resolve(out, "pack.webp"), pack);

  const full = await (await render("none", logo)).png().toBuffer();
  const cutout = await sharp(full).trim({ threshold: 0 }).resize({ width: 900, height: 900, fit: "inside" }).webp({ quality: 88 }).toBuffer();
  await writeFile(resolve(out, "cutout.webp"), cutout);
  console.log(`placeholder pack ${pack.length} B, cutout ${cutout.length} B`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
