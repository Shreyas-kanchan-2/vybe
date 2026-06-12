// nsfwDetector.js — Lightweight skin-tone analyzer for NSFW detection (Sharp-based)
// Uses Sharp for non-blocking, multi-threaded image processing instead of Jimp.
const sharp = require('sharp');

/**
 * Checks if a pixel matches skin-tone ranges in RGB color space.
 * This is a standard CV heuristic for detecting large areas of skin.
 */
function isSkinPixel(r, g, b) {
  // Rule 1: Standard skin color range under normal lighting
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  
  const rgbRule = r > 95 && g > 40 && b > 20 && (max - min > 15) && Math.abs(r - g) > 15 && r > g && r > b;
  
  // Rule 2: Skin color range under shadow or side-lighting
  const shadowRule = r > 220 && g > 210 && b > 170 && Math.abs(r - g) <= 15 && r > b && g > b;

  return rgbRule || shadowRule;
}

/**
 * Analyze an image and return an NSFW classification score based on skin-tone density.
 * Uses Sharp for async, non-blocking image processing.
 * @param {string} imagePath - Path to the image file to analyze
 * @returns {Promise<{nsfw: boolean, score: number}>} Analysis results
 */
async function analyzeImage(imagePath) {
  try {
    if (!imagePath) {
      return { nsfw: false, score: 0 };
    }

    // Resize to 80x80 and extract raw RGB pixel buffer — processed in native thread pool
    const { data, info } = await sharp(imagePath)
      .resize(80, 80, { fit: 'cover' })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const totalPixels = info.width * info.height;
    let skinPixels = 0;

    // Iterate raw RGB buffer (3 bytes per pixel)
    for (let i = 0; i < data.length; i += 3) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      if (isSkinPixel(r, g, b)) {
        skinPixels++;
      }
    }

    const skinPercentage = parseFloat((skinPixels / totalPixels).toFixed(4));
    
    // Default threshold is 40% skin density.
    // If the image is 40% or more skin, we classify it as NSFW.
    const NSFW_THRESHOLD = 0.40;
    const nsfw = skinPercentage >= NSFW_THRESHOLD;

    console.log(`[NSFW Detector] Analysis complete. Skin tone density: ${(skinPercentage * 100).toFixed(2)}% | Flagged: ${nsfw}`);
    return { nsfw, score: skinPercentage };
  } catch (err) {
    console.error('[NSFW Detector] Error analyzing image:', err);
    // Return safe default if processing fails (fail-safe rather than blocking service)
    return { nsfw: false, score: 0 };
  }
}

module.exports = {
  analyzeImage
};
