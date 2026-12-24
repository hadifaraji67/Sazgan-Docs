// ساخت محتوای اپ: کپی PDFها، استخراج متن، ساخت catalog.json و learn.json
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import os from 'os';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const W = (...p) => path.join(root, 'www', ...p);
const NM = (...p) => path.join(root, 'node_modules', ...p);

for (const d of ['lib', 'files', 'data', 'fonts', 'learn-images']) fs.rmSync(W(d), { recursive: true, force: true });
for (const d of ['lib', 'files', 'data', 'fonts', 'learn-images']) fs.mkdirSync(W(d), { recursive: true });

for (const f of ['pdf.min.mjs', 'pdf.worker.min.mjs'])
  fs.copyFileSync(NM('pdfjs-dist/legacy/build', f), W('lib', f));
for (const f of ['Vazirmatn-Regular.woff2', 'Vazirmatn-Medium.woff2', 'Vazirmatn-Bold.woff2'])
  fs.copyFileSync(NM('vazirmatn/fonts/webfonts', f), W('fonts', f));

const contentDir = path.join(root, 'content');
const optimizePdfs = process.env.PDF_OPTIMIZE === '1';

// Keep source PDFs intact. A candidate is used only when Ghostscript makes it
// smaller and PDF.js confirms identical page count and extracted text.
async function readPdfText(pdfBytes) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdfBytes), useSystemFonts: true }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    pages.push(tc.items.map(i => i.str).join(' ').normalize('NFKC')
      .replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/\s+/g, ' ').trim());
  }
  return { doc, pages };
}

function optimizePdfCandidate(sourcePath) {
  if (!optimizePdfs) return null;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sazgan-pdf-'));
  const candidatePath = path.join(tempDir, 'optimized.pdf');
  try {
    execFileSync('gs', [
      '-q', '-dNOPAUSE', '-dBATCH', '-dSAFER', '-sDEVICE=pdfwrite',
      '-dCompatibilityLevel=1.5', '-dDetectDuplicateImages=true',
      '-dCompressFonts=true', '-dSubsetFonts=true',
      '-dDownsampleColorImages=true', '-dColorImageResolution=180',
      '-dColorImageDownsampleType=/Bicubic',
      '-dDownsampleGrayImages=true', '-dGrayImageResolution=180',
      '-dGrayImageDownsampleType=/Bicubic',
      '-dDownsampleMonoImages=true', '-dMonoImageResolution=300',
      '-dJPEGQ=88', `-sOutputFile=${candidatePath}`, sourcePath
    ], { stdio: 'pipe', timeout: 240000 });
    if (!fs.existsSync(candidatePath) || fs.statSync(candidatePath).size >= fs.statSync(sourcePath).size) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      return null;
    }
    return { tempDir, candidatePath };
  } catch (error) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    console.warn(`⚠️ بهینه‌سازی انجام نشد؛ نسخه اصلی حفظ می‌شود: ${path.basename(sourcePath)} (${error.message})`);
    return null;
  }
}

// کپی تصاویر مقالات آموزشی
const imgSrc = path.join(contentDir, 'learn-images');
if (fs.existsSync(imgSrc)) {
  for (const f of fs.readdirSync(imgSrc)) {
    fs.copyFileSync(path.join(imgSrc, f), W('learn-images', f));
    console.log(`🖼  ${f}`);
  }
}

const slugs = fs.readdirSync(contentDir).filter(d => fs.statSync(path.join(contentDir, d)).isDirectory() && d !== 'learn' && d !== 'learn-images').sort();

const catalog = { products: [] };
const index = [];

for (const slug of slugs) {
  const dir = path.join(contentDir, slug);
  const metaPath = path.join(dir, 'product.json');
  const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};
  const pdfs = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.pdf')).sort();
  const product = { slug, title: meta.title || slug, summary: meta.summary || '', group: meta.group || '', files: [] };
  fs.mkdirSync(W('files', slug), { recursive: true });

  for (const name of pdfs) {
    const id = `${slug}/${name}`;
    const sourcePath = path.join(dir, name);
    const sourceBytes = fs.readFileSync(sourcePath);
    let chosenBytes = sourceBytes;
    let parsed = await readPdfText(sourceBytes);
    const candidate = optimizePdfCandidate(sourcePath);

    if (candidate) {
      try {
        const candidateBytes = fs.readFileSync(candidate.candidatePath);
        const optimized = await readPdfText(candidateBytes);
        const sameText = parsed.doc.numPages === optimized.doc.numPages &&
          parsed.pages.length === optimized.pages.length &&
          parsed.pages.every((text, i) => text === optimized.pages[i]);
        if (sameText && candidateBytes.length < sourceBytes.length) {
          chosenBytes = candidateBytes;
          await parsed.doc.destroy();
          parsed = optimized;
          console.log(`🗜️ ${id}: ${(sourceBytes.length / 1024 / 1024).toFixed(2)} → ${(chosenBytes.length / 1024 / 1024).toFixed(2)} MB`);
        } else {
          await optimized.doc.destroy();
          console.log(`↪️ ${id}: متن/صفحات تغییر کرد؛ نسخه اصلی حفظ شد`);
        }
      } catch (error) {
        console.warn(`⚠️ اعتبارسنجی نسخه فشرده ناموفق بود؛ نسخه اصلی حفظ شد: ${id}`);
      } finally {
        fs.rmSync(candidate.tempDir, { recursive: true, force: true });
      }
    }

    fs.writeFileSync(W('files', slug, name), chosenBytes);
    for (let p = 0; p < parsed.pages.length; p++) {
      const t = parsed.pages[p];
      if (t) index.push({ f: id, p: p + 1, t });
    }
    const pages = parsed.doc.numPages;
    await parsed.doc.destroy();
    const title = (meta.titles && meta.titles[name]) || name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ');
    product.files.push({ id, name, title, pages, size: chosenBytes.length });
    console.log(`✓ ${id} (${pages} صفحه، ${(chosenBytes.length / 1024 / 1024).toFixed(2)} MB)`);
  }
  catalog.products.push(product);
}

// ---- پردازش مقالات آموزشی ----
const learnDir = path.join(contentDir, 'learn');
const learn = { articles: [] };
if (fs.existsSync(learnDir)) {
  const files = fs.readdirSync(learnDir).filter(f => f.endsWith('.md')).sort();
  for (const file of files) {
    const body = fs.readFileSync(path.join(learnDir, file), 'utf8');
    const titleMatch = body.match(/^#\s+(.+)$/m);
    const title = titleMatch ? titleMatch[1].trim() : file.replace(/\.md$/, '');
    const slug = file.replace(/^\d+-/, '').replace(/\.md$/, '');
    learn.articles.push({ slug, title, body });
    console.log(`📖 مقاله: ${title}`);
  }
}
fs.writeFileSync(W('data', 'learn.json'), JSON.stringify(learn));

const version = {
  version: (process.env.APP_VERSION || fs.readFileSync(path.join(root, 'VERSION'), 'utf8')).trim(),
  build: process.env.APP_BUILD || 'dev',
  date: new Date().toISOString(),
  products: catalog.products.length,
  files: catalog.products.reduce((a, p) => a + p.files.length, 0),
  articles: learn.articles.length
};
fs.writeFileSync(W('data', 'app.json'), fs.existsSync(path.join(contentDir, 'app.json')) ? fs.readFileSync(path.join(contentDir, 'app.json')) : '{}');
fs.writeFileSync(W('data', 'version.json'), JSON.stringify(version));
fs.writeFileSync(W('data', 'catalog.json'), JSON.stringify(catalog));
fs.writeFileSync(W('data', 'index.json'), JSON.stringify(index));
console.log(`محصول: ${catalog.products.length} | صفحه‌ها: ${index.length} | مقاله: ${learn.articles.length}`);
