// Reading the text in a picture (a scanned driver's licence), on this machine only: nothing is uploaded anywhere.
// On a Mac it uses macOS's own text recognition (Vision, through vision-ocr.jxa); a PDF is turned into a picture of
// its first page with sips first. Anywhere else it uses tesseract when that is installed. No reader → '' (callers
// treat that as "couldn't read it", never as an error).
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL('./vision-ocr.jxa', import.meta.url));
const TIMEOUT = 60_000;
export const OCR_TYPES = /\.(?:jpe?g|png|heic|heif|tiff?|bmp|gif|webp|pdf)$/i;

let tesseract;   // undefined: not looked for yet
async function hasTesseract() {
  if (tesseract === undefined) tesseract = await run('tesseract', ['--version'], { timeout: 10_000 }).then(() => true, () => false);
  return tesseract;
}

/** Whether this machine can read pictures at all. */
export const ocrAvailable = async () => process.platform === 'darwin' || hasTesseract();

/** The text in a picture or PDF (bytes, with its file name for the type). '' when it can't be read. */
export async function ocrText(bytes, name) {
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? 'png').toLowerCase();
  const dir = mkdtempSync(join(tmpdir(), 'runner-ocr-'));
  try {
    let file = join(dir, `in.${ext}`);
    writeFileSync(file, bytes);
    if (process.platform === 'darwin') {
      if (ext === 'pdf') {
        const png = join(dir, 'page.png');
        await run('sips', ['-s', 'format', 'png', file, '--out', png], { timeout: TIMEOUT });
        file = png;
      }
      const { stdout } = await run('osascript', ['-l', 'JavaScript', SCRIPT, file], { timeout: TIMEOUT, maxBuffer: 4 << 20 });
      return stdout.trim();
    }
    if (ext === 'pdf' || !(await hasTesseract())) return '';
    const { stdout } = await run('tesseract', [file, 'stdout'], { timeout: TIMEOUT, maxBuffer: 4 << 20 });
    return stdout.trim();
  } catch {
    return '';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
