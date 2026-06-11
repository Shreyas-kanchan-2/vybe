// nsfwDetector.js — Pure JS lightweight skin-tone analyzer for NSFW detection
let JimpInstance = null;
let intToRGBAInstance = null;

function loadJimp() {
  if (!JimpInstance) {
    const jimp = require('jimp');
    JimpInstance = jimp.Jimp;
    intToRGBAInstance = jimp.intToRGBA;
  }
  return { Jimp: JimpInstance, intToRGBA: intToRGBAInstance };
}

/**
 * Checks if a pixel matches skin-tone ranges in RGB/YCbCr-approx color space.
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
 * @param {string} imagePath - Path to the image file to analyze
 * @returns {Promise<{nsfw: boolean, score: number}>} Analysis results
 */
async function analyzeImage(imagePath) {
  try {
    if (!imagePath) {
      return { nsfw: false, score: 0 };
    }

    const { Jimp, intToRGBA } = loadJimp();

    // Load the image using Jimp
    const image = await Jimp.read(imagePath);
    
    // Resize the image to 80x80 to speed up analysis and reduce memory footprint.
    // This gives us 6400 pixels to analyze, which is plenty for a skin-tone density test.
    image.resize({ w: 80, h: 80 });

    let skinPixels = 0;
    const width = image.width;
    const height = image.height;
    const totalPixels = width * height;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const hex = image.getPixelColor(x, y);
        const rgba = intToRGBA(hex);
        
        // Skip fully transparent pixels
        if (rgba.a < 50) continue;

        if (isSkinPixel(rgba.r, rgba.g, rgba.b)) {
          skinPixels++;
        }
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
