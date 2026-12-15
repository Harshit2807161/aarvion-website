/**
 * Prescription PDFs for `admin-viewer.spec.ts`, written out by hand (no xref table: pdf.js rebuilds
 * it, as it does for the other fixtures). Each page is 200 x 200 pt.
 */
const latin1 = (s: string) => Buffer.from(s, "latin1");

/**
 * A hostile document that still has something to read. Catalog: an `/OpenAction` that runs
 * script, a JavaScript additional action and a document-level script. Every page: a blue square
 * (page content), a full-page Link to a foreign host, a Link that launches a program, a button
 * Widget whose mouse-up action runs script, and a red Square annotation that exists only as an
 * appearance stream (like a signature or stamp), so the test can tell it was painted.
 */
export function hostilePdf(pages = 3): Buffer {
  const objs: string[] = [];
  const kids: string[] = [];
  // 1 catalog, 2 pages, then per page: page, content, 4 annotations, appearance stream.
  objs[1] =
    "<< /Type /Catalog /Pages 2 0 R " +
    '/OpenAction << /S /JavaScript /JS (app.alert\\(1\\); this.getURL\\("https://evil.test/a"\\)) >> ' +
    '/AA << /WC << /S /JavaScript /JS (app.launchURL\\("https://evil.test/b"\\)) >> >> ' +
    "/Names << /JavaScript << /Names [(x) << /S /JavaScript /JS (1) >>] >> >> >>";
  for (let i = 0; i < pages; i++) {
    const base = 3 + i * 7;
    const [page, content, uri, launch, widget, square, ap] = [0, 1, 2, 3, 4, 5, 6].map(
      (n) => base + n,
    );
    kids.push(`${page} 0 R`);
    objs[page!] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents ${content} 0 R ` +
      `/Annots [${uri} 0 R ${launch} 0 R ${widget} 0 R ${square} 0 R] >>`;
    const draw = "0 0 1 rg 20 20 60 60 re f";
    objs[content!] = `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`;
    objs[uri!] =
      "<< /Type /Annot /Subtype /Link /Rect [0 0 200 200] /Border [0 0 0] " +
      "/A << /S /URI /URI (https://evil.test/link) >> >>";
    objs[launch!] =
      "<< /Type /Annot /Subtype /Link /Rect [0 0 200 200] /Border [0 0 0] " +
      "/A << /S /Launch /F (cmd.exe) >> >>";
    objs[widget!] =
      "<< /Type /Annot /Subtype /Widget /FT /Btn /Ff 65536 /T (b) /Rect [0 0 200 200] " +
      "/AA << /U << /S /JavaScript /JS (app.alert\\(2\\)) >> /E << /S /JavaScript /JS (1) >> >> >>";
    objs[square!] =
      `<< /Type /Annot /Subtype /Square /F 4 /Rect [120 120 180 180] /AP << /N ${ap} 0 R >> >>`;
    const red = "1 0 0 rg 0 0 60 60 re f";
    objs[ap!] =
      `<< /Type /XObject /Subtype /Form /BBox [0 0 60 60] /Length ${red.length} >>\nstream\n${red}\nendstream`;
  }
  objs[2] = `<< /Type /Pages /Count ${pages} /Kids [${kids.join(" ")}] >>`;
  return assemble(objs);
}

/**
 * One page that is only an 8 x 8 black image, CCITT Group 4 coded and ASCII-hex wrapped, drawn
 * 100 pt wide in the middle. pdf.js 6 decodes CCITT through the same wasm path as JBIG2 and JPEG
 * 2000; without its plain-JS fallbacks the page comes back blank and nothing reports it.
 */
export function ccittPdf(): Buffer {
  // Row 1: horizontal mode (001), white run 0 (00110101), black run 8 (000101); rows 2 to 8: V0 V0
  // ("11" each); then EOFB (two 000000000001), padded to a byte.
  const bits = "001" + "00110101" + "000101" + "11".repeat(7) + "000000000001".repeat(2);
  const padded = bits.padEnd(Math.ceil(bits.length / 8) * 8, "0");
  const hex = padded
    .match(/.{8}/g)!
    .map((b) => parseInt(b, 2).toString(16).padStart(2, "0"))
    .join("");
  const data = `${hex}>`;
  const draw = "q 100 0 0 100 50 50 cm /Im0 Do Q";
  const objs: string[] = [];
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] = "<< /Type /Pages /Count 1 /Kids [3 0 R] >>";
  objs[3] =
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R " +
    "/Resources << /XObject << /Im0 5 0 R >> >> >>";
  objs[4] = `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`;
  objs[5] =
    "<< /Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray " +
    "/BitsPerComponent 1 /Filter [/ASCIIHexDecode /CCITTFaxDecode] " +
    `/DecodeParms [null << /K -1 /Columns 8 /Rows 8 >>] /Length ${data.length} >>\n` +
    `stream\n${data}\nendstream`;
  return assemble(objs);
}

function assemble(objs: string[]): Buffer {
  let out = "%PDF-1.7\n";
  for (let n = 1; n < objs.length; n++) out += `${n} 0 obj\n${objs[n]}\nendobj\n`;
  out += `trailer\n<< /Root 1 0 R /Size ${objs.length} >>\nstartxref\n0\n%%EOF\n`;
  return latin1(out);
}
