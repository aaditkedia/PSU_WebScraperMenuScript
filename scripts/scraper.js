const axios = require('axios');
const cheerio = require('cheerio');
const createCsvWriter = require('csv-writer').createObjectCsvWriter;
const pLimit = require('p-limit').default;
const fs = require('fs');
const path = require('path');

class OptimizedPSUScraper {
  constructor(config = {}) {
    this.baseUrl = 'https://www.absecom.psu.edu/menus/user-pages/daily-menu.cfm';
    this.menuData = [];
    this.config = {
      maxCombinations: config.maxCombinations ?? Infinity,
      concurrency: config.concurrency ?? 3,
      delay: config.delay ?? 300,
    };

    this.client = axios.create({
      timeout: 10000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
        'Accept-Encoding': 'gzip, deflate',
        'Connection': 'keep-alive',
      },
    });
  }

  async getFormOptions() {
    console.log('Fetching form options...');
    
    try {
      const response = await this.client.get(this.baseUrl);
      const $ = cheerio.load(response.data);
      
      const form = $('form[action="daily-menu.cfm"]');
      if (form.length === 0) {
        throw new Error('Could not find the menu form');
      }

      // Extract dates
      const dates = {};
      $('select[name="selMenuDate"] option').each((_, option) => {
        const value = $(option).val();
        const text = $(option).text().trim();
        if (value && text) {
          dates[value] = text;
        }
      });

      // Extract meals
      const meals = {};
      $('select[name="selMeal"] option').each((_, option) => {
        const value = $(option).val();
        const text = $(option).text().trim();
        if (value && text) {
          meals[value] = text;
        }
      });

      // Extract only University Park campuses
      const campuses = {};
      $('select[name="selCampus"] option').each((_, option) => {
        const value = $(option).val();
        const text = $(option).text().trim();
        if (value && text && text.startsWith('UP:')) {
          campuses[value] = text;
        }
      });

      console.log(`Found ${Object.keys(dates).length} dates, ${Object.keys(meals).length} meals, ${Object.keys(campuses).length} UP campuses`);
      
      return { dates, meals, campuses };
    } catch (error) {
      console.error('Error fetching form options:', error);
      return { dates: {}, meals: {}, campuses: {} };
    }
  }

  async scrapeMenuForCombination(dateValue, mealValue, campusValue, dateText, mealText, campusText) {
    console.log(`  Scraping: ${campusText} - ${mealText} - ${dateText}`);

    try {
      const formData = new URLSearchParams({
        selMenuDate: dateValue,
        selMeal: mealValue,
        selCampus: campusValue,
      });

      const response = await this.client.post(this.baseUrl, formData.toString(), {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      });

      const $ = cheerio.load(response.data);
      const menuItems = this.extractMenuItemsWithLinks($);

      // Process nutrition data concurrently
      const nutritionPromises = menuItems.map(async ([itemName, nutritionLink]) => {
        const nutritionData = nutritionLink ? await this.scrapeNutritionData(nutritionLink) : {};
        
        return {
          date: dateText,
          meal: mealText,
          campus: campusText,
          item: itemName,
          nutritionLink,
          scrapedAt: new Date().toISOString(),
          ...nutritionData,
        };
      });

      const itemsWithNutrition = await Promise.all(nutritionPromises);
      this.menuData.push(...itemsWithNutrition);

      // Rate limiting
      await this.delay(this.config.delay);
    } catch (error) {
      console.error(`    Error scraping ${campusText} - ${mealText} - ${dateText}:`, error);
    }
  }

  extractMenuItemsWithLinks($) {
    const menuItems = [];

    // Extract menu items with nutrition links
    $('a[href*="nutrition-label.cfm"]').each((_, element) => {
      const itemName = $(element).text().trim();
      if (itemName && itemName.length > 2) {
        const href = $(element).attr('href');
        const nutritionLink = href ? new URL(href, this.baseUrl).toString() : null;
        menuItems.push([itemName, nutritionLink]);
      }
    });

    return menuItems;
  }

  async scrapeNutritionData(nutritionUrl) {
    try {
      console.log(`    Scraping nutrition: ${nutritionUrl}`);
      
      const response = await this.client.get(nutritionUrl);
      const $ = cheerio.load(response.data);
      
      const nutritionData = {};
      const bodyText = $('body').text();

      // Check if nutrition data is not available
      if (bodyText.includes('Nutrition information is not available')) {
        await this.delay(100);
        return {};
      }

      // Extract all text content and look for nutrition facts
      const lines = bodyText.split('\n').map(line => line.trim()).filter(line => line);
      
      // Parse nutrition facts - look for patterns like "Calories: 372" or "Calories 372"
      const patterns = {
        calories: /^Calories:?\s*(\d+)$/i,
        caloriesFromFat: /^Calories from Fat:?\s*(\d+)$/i,
        totalFat: /^Total Fat\s*([\d.]+)\s*g/i,
        saturatedFat: /^Sat(?:urated)? Fat\s*([\d.]+)\s*g/i,
        transFat: /^Trans Fat\s*([\d.]+)\s*g/i,
        cholesterol: /^Cholesterol\s*([\d.]+)\s*mg/i,
        sodium: /^Sodium\s*([\d.]+)\s*mg/i,
        totalCarb: /^Total Carb(?:ohydrate)?\s*([\d.]+)\s*g/i,
        dietaryFiber: /^Dietary Fiber\s*([\d.]+)\s*g/i,
        sugars: /^Sugars\s*([\d.]+)\s*g/i,
        protein: /^Protein\s*([\d.]+)\s*g/i,
        servingSize: /^Serving Size:?\s*(.+)$/i,
      };

      // First pass: look for exact line matches
      lines.forEach(line => {
        Object.entries(patterns).forEach(([field, pattern]) => {
          const match = line.match(pattern);
          if (match) {
            if (field === 'servingSize') {
              nutritionData[field] = match[1];
            } else {
              nutritionData[field] = match[1];
            }
          }
        });
      });

      // Second pass: regex on full text if first pass missed data
      if (Object.keys(nutritionData).length === 0) {
        const flexPatterns = {
          calories: /Calories:?\s*(\d+)/i,
          protein: /Protein:?\s*([\d.]+)/i,
          totalFat: /Total Fat:?\s*([\d.]+)/i,
          cholesterol: /Cholesterol:?\s*([\d.]+)/i,
          sodium: /Sodium:?\s*([\d.]+)/i,
          totalCarb: /Total Carb:?\s*([\d.]+)/i,
          dietaryFiber: /Dietary Fiber:?\s*([\d.]+)/i,
          sugars: /Sugars:?\s*([\d.]+)/i,
        };

        Object.entries(flexPatterns).forEach(([field, pattern]) => {
          const match = bodyText.match(pattern);
          if (match) {
            nutritionData[field] = match[1];
          }
        });
      }

      await this.delay(100); // Small delay for nutrition pages
      return nutritionData;
    } catch (error) {
      console.error(`      Error scraping nutrition data:`, error);
      return {};
    }
  }

  mapNutritionField(key, value, nutritionData) {
    const fieldMap = {
      'calories': 'calories',
      'protein': 'protein',
      'carbohydrates': 'carbohydrates',
      'carbs': 'carbohydrates',
      'fat': 'fat',
      'fiber': 'fiber',
      'sugar': 'sugar',
      'sodium': 'sodium',
      'cholesterol': 'cholesterol',
      'serving size': 'servingSize',
    };

    const normalizedKey = key.toLowerCase();
    for (const [pattern, field] of Object.entries(fieldMap)) {
      if (normalizedKey.includes(pattern)) {
        nutritionData[field] = value;
        break;
      }
    }
  }

  async scrapeAllCombinations() {
    const { dates, meals, campuses } = await this.getFormOptions();
    
    const combinations = [];

    for (const [dateValue, dateText] of Object.entries(dates)) {
      for (const [mealValue, mealText] of Object.entries(meals)) {
        for (const [campusValue, campusText] of Object.entries(campuses)) {
          combinations.push([dateValue, mealValue, campusValue, dateText, mealText, campusText]);
          
          if (combinations.length >= this.config.maxCombinations) {
            break;
          }
        }
        if (combinations.length >= this.config.maxCombinations) {
          break;
        }
      }
      if (combinations.length >= this.config.maxCombinations) {
        break;
      }
    }

    console.log(`Processing ${combinations.length} combinations with ${this.config.concurrency} concurrent requests`);

    // Process combinations concurrently with rate limiting
    const limit = pLimit(this.config.concurrency);
    const promises = combinations.map(([dateValue, mealValue, campusValue, dateText, mealText, campusText]) =>
      limit(() => this.scrapeMenuForCombination(dateValue, mealValue, campusValue, dateText, mealText, campusText))
    );

    await Promise.all(promises);
    console.log(`Processed ${combinations.length} combinations`);
  }

  displayResults() {
    if (this.menuData.length === 0) {
      console.log('No menu items found.');
      return;
    }

    console.log('\n' + '='.repeat(80));
    console.log('OPTIMIZED UNIVERSITY PARK MENU SCRAPER RESULTS');
    console.log('='.repeat(80));
    console.log(`Total items found: ${this.menuData.length}`);
    console.log(`Scraped at: ${new Date().toISOString()}`);
    console.log('='.repeat(80));

    // Group by campus, then date, then meal
    const grouped = this.menuData.reduce((acc, item) => {
      if (!acc[item.campus]) acc[item.campus] = {};
      if (!acc[item.campus][item.date]) acc[item.campus][item.date] = {};
      if (!acc[item.campus][item.date][item.meal]) acc[item.campus][item.date][item.meal] = [];
      acc[item.campus][item.date][item.meal].push(item);
      return acc;
    }, {});

    Object.keys(grouped).sort().forEach(campus => {
      console.log(`\n${'='.repeat(60)}`);
      console.log(`Campus: ${campus}`);
      console.log('='.repeat(60));

      Object.keys(grouped[campus]).sort().forEach(date => {
        Object.keys(grouped[campus][date]).sort().forEach(meal => {
          console.log(`\n${date} - ${meal}:`);
          console.log('-'.repeat(40));

          grouped[campus][date][meal].forEach((item, index) => {
            const nutritionInfo = [];
            if (item.calories) nutritionInfo.push(`${item.calories} cal`);
            if (item.protein) nutritionInfo.push(`${item.protein}g protein`);
            if (item.totalCarb) nutritionInfo.push(`${item.totalCarb}g carbs`);
            if (item.totalFat) nutritionInfo.push(`${item.totalFat}g fat`);

            const nutritionStr = nutritionInfo.length > 0 ? ` (${nutritionInfo.join(', ')})` : '';
            console.log(`  ${index + 1}. ${item.item}${nutritionStr}`);
          });
        });
      });
    });

    console.log('\n' + '='.repeat(80));
  }

  // Parse serving size to extract weight in grams
  parseServingSize(servingSize) {
    if (!servingSize || servingSize === 'N/A' || typeof servingSize !== 'string') {
      return null;
    }
    
    const normalized = servingSize.toLowerCase().trim();
    
    // Extract number (handles decimals and fractions)
    const numberMatch = normalized.match(/(\d+\.?\d*)\s*(?:g|gram|grams|oz|ounce|ounces|cup|cups|ml|milliliter|milliliters|l|liter|liters)/i);
    if (!numberMatch) {
      // Try to extract just a number
      const simpleMatch = normalized.match(/(\d+\.?\d*)/);
      if (simpleMatch) {
        return parseFloat(simpleMatch[1]); // Assume grams if no unit
      }
      return null;
    }
    
    const value = parseFloat(numberMatch[1]);
    const unit = normalized.substring(numberMatch[0].length - normalized.length + numberMatch[1].length).trim();
    
    // Convert to grams
    if (unit.includes('oz') || unit.includes('ounce')) {
      return value * 28.35; // 1 oz = 28.35g
    } else if (unit.includes('cup')) {
      return value * 240; // Approximate: 1 cup ≈ 240g
    } else if (unit.includes('ml') || unit.includes('milliliter') || unit.includes('l') || unit.includes('liter')) {
      return value; // Assume 1ml ≈ 1g for most foods
    } else {
      return value; // Assume grams
    }
  }

  // Calculate High Protein Score (0-100)
  calculateHighProteinScore(item) {
    // Return 0 if no protein data (can't score without protein)
    if (!item.protein) return 0;
    
    let score = 0;
    
    // Protein content (0-35 points)
    if (item.protein >= 30) score += 35;
    else if (item.protein >= 20) score += 25;
    else if (item.protein >= 15) score += 18;
    else if (item.protein >= 10) score += 10;
    else score += 5;
    
    // Protein-to-calorie ratio (0-30 points)
    if (item.calories && item.calories > 0) {
      const proteinRatio = item.protein / item.calories;
      if (proteinRatio >= 0.15) score += 30;
      else if (proteinRatio >= 0.10) score += 22;
      else if (proteinRatio >= 0.07) score += 12;
      else if (proteinRatio >= 0.05) score += 6;
    }
    
    // Serving size / Satiety factor (0-20 points)
    const servingSizeGrams = this.parseServingSize(item.servingSize);
    if (servingSizeGrams) {
      const proteinPerGram = item.protein / servingSizeGrams;
      if (servingSizeGrams >= 200 && proteinPerGram >= 0.1) score += 20;
      else if (servingSizeGrams >= 150 && proteinPerGram >= 0.08) score += 15;
      else if (servingSizeGrams >= 100 && proteinPerGram >= 0.06) score += 10;
      else if (servingSizeGrams >= 50) score += 5;
    }
    
    // Moderate calories bonus (0-10 points)
    if (item.calories) {
      if (item.calories >= 300 && item.calories <= 600) score += 10;
      else if (item.calories >= 250 && item.calories <= 700) score += 7;
      else if (item.calories >= 200 && item.calories <= 800) score += 4;
    }
    
    // Low carb/fat bonus (0-5 points)
    const carbs = item.totalCarb || 0;
    const fat = item.totalFat || 0;
    if (carbs < 30 && fat < 15) score += 5;
    else if (carbs < 40 && fat < 20) score += 3;
    
    return Math.min(100, Math.round(score));
  }

  // Calculate Weight Loss Score (0-100)
  calculateWeightLossScore(item) {
    let score = 0;
    
    // Low calories (0-25 points)
    if (item.calories) {
      if (item.calories < 300) score += 25;
      else if (item.calories <= 400) score += 20;
      else if (item.calories <= 500) score += 12;
      else if (item.calories <= 600) score += 4;
      else score -= 5;
      
      // Calorie density / Serving size factor (0-20 points)
      const servingSizeGrams = this.parseServingSize(item.servingSize);
      if (servingSizeGrams && servingSizeGrams > 0) {
        const calorieDensity = item.calories / servingSizeGrams;
        if (servingSizeGrams >= 200 && calorieDensity < 1.5) score += 20;
        else if (servingSizeGrams >= 150 && calorieDensity < 2.0) score += 15;
        else if (servingSizeGrams >= 100 && calorieDensity < 2.5) score += 10;
        else if (servingSizeGrams >= 50 && calorieDensity < 3.0) score += 5;
        if (calorieDensity > 4.0) score -= 5;
      }
    }
    
    // High protein (0-20 points)
    if (item.protein) {
      if (item.protein >= 25) score += 20;
      else if (item.protein >= 20) score += 16;
      else if (item.protein >= 15) score += 12;
      else if (item.protein >= 10) score += 8;
      else if (item.protein >= 5) score += 4;
    }
    
    // High fiber (0-15 points)
    if (item.dietaryFiber) {
      if (item.dietaryFiber >= 8) score += 15;
      else if (item.dietaryFiber >= 5) score += 10;
      else if (item.dietaryFiber >= 3) score += 5;
    }
    
    // Low sugar (0-10 points)
    if (item.sugars !== null && item.sugars !== undefined) {
      if (item.sugars < 5) score += 10;
      else if (item.sugars < 10) score += 7;
      else if (item.sugars < 15) score += 4;
      else if (item.sugars > 25) score -= 5;
    }
    
    // Low fat (0-5 points)
    if (item.totalFat !== null && item.totalFat !== undefined) {
      if (item.totalFat < 10) score += 5;
      else if (item.totalFat < 15) score += 3;
      else if (item.totalFat < 20) score += 2;
      else if (item.totalFat > 30) score -= 3;
    }
    
    // Low sodium (0-5 points)
    if (item.sodium !== null && item.sodium !== undefined) {
      if (item.sodium < 300) score += 5;
      else if (item.sodium < 500) score += 3;
      else if (item.sodium > 1000) score -= 3;
    }
    
    return Math.max(0, Math.min(100, Math.round(score)));
  }

  async saveToCsv(filename) {
    if (this.menuData.length === 0) {
      console.log('No data to save.');
      return;
    }

    // Calculate diet scores for all items
    console.log('\nCalculating diet scores...');
    const dataWithScores = this.menuData.map(item => ({
      ...item,
      highProteinScore: this.calculateHighProteinScore(item),
      weightLossScore: this.calculateWeightLossScore(item)
    }));
    console.log(`Calculated scores for ${dataWithScores.length} items`);

    // Delete old CSV files before creating a new one
    try {
      // CSV files are saved to root directory (parent of scripts/)
      const rootDir = path.join(__dirname, '..');
      const files = fs.readdirSync(rootDir);
      const oldCsvFiles = files.filter(f => f.startsWith('psu_menu_') && f.endsWith('.csv'));
      
      if (oldCsvFiles.length > 0) {
        console.log(`\nDeleting ${oldCsvFiles.length} old CSV file(s)...`);
        oldCsvFiles.forEach(file => {
          try {
            fs.unlinkSync(path.join(rootDir, file));
            console.log(`  Deleted: ${file}`);
          } catch (err) {
            console.error(`  Error deleting ${file}:`, err.message);
          }
        });
      }
    } catch (error) {
      console.error('Error cleaning up old CSV files:', error.message);
    }

    const defaultFilename = `psu_menu_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5)}.csv`;
    // Save CSV files to root directory (parent of scripts/)
    const rootDir = path.join(__dirname, '..');
    const outputFilename = filename ? path.join(rootDir, filename) : path.join(rootDir, defaultFilename);

    try {
      const csvWriter = createCsvWriter({
        path: outputFilename,
        header: [
          { id: 'date', title: 'Date' },
          { id: 'meal', title: 'Meal' },
          { id: 'campus', title: 'Campus' },
          { id: 'item', title: 'Item' },
          { id: 'nutritionLink', title: 'Nutrition Link' },
          { id: 'servingSize', title: 'Serving Size' },
          { id: 'calories', title: 'Calories' },
          { id: 'caloriesFromFat', title: 'Calories from Fat' },
          { id: 'totalFat', title: 'Total Fat (g)' },
          { id: 'saturatedFat', title: 'Saturated Fat (g)' },
          { id: 'transFat', title: 'Trans Fat (g)' },
          { id: 'cholesterol', title: 'Cholesterol (mg)' },
          { id: 'sodium', title: 'Sodium (mg)' },
          { id: 'totalCarb', title: 'Total Carbohydrates (g)' },
          { id: 'dietaryFiber', title: 'Dietary Fiber (g)' },
          { id: 'sugars', title: 'Sugars (g)' },
          { id: 'protein', title: 'Protein (g)' },
          { id: 'highProteinScore', title: 'High Protein Score' },
          { id: 'weightLossScore', title: 'Weight Loss Score' },
          { id: 'scrapedAt', title: 'Scraped At' },
        ],
      });

      await csvWriter.writeRecords(dataWithScores);
      
      console.log(`\nData saved to: ${outputFilename}`);
      console.log(`Total records: ${dataWithScores.length}`);

      // Show summary statistics
      const campuses = new Set(this.menuData.map(item => item.campus)).size;
      const dates = new Set(this.menuData.map(item => item.date)).size;
      const meals = new Set(this.menuData.map(item => item.meal)).size;
      const uniqueItems = new Set(this.menuData.map(item => item.item)).size;
      
      const nutritionFields = ['calories', 'protein', 'totalFat', 'totalCarb', 'dietaryFiber', 'sugars', 'sodium', 'cholesterol'];
      const itemsWithNutrition = this.menuData.filter(item => 
        nutritionFields.some(field => item[field])
      ).length;

      console.log('\nSummary:');
      console.log(`  Campuses: ${campuses}`);
      console.log(`  Dates: ${dates}`);
      console.log(`  Meals: ${meals}`);
      console.log(`  Unique items: ${uniqueItems}`);
      console.log(`  Items with nutrition data: ${itemsWithNutrition}`);
      
      const availableNutrition = nutritionFields.filter(field => 
        this.menuData.some(item => item[field])
      );
      if (availableNutrition.length > 0) {
        console.log(`  Nutrition fields available: ${availableNutrition.join(', ')}`);
      }
    } catch (error) {
      console.error('Error saving to CSV:', error);
    }
  }

  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async run() {
    console.log('Starting Optimized University Park Menu Scraper...');
    console.log(`Target URL: ${this.baseUrl}`);
    console.log(`Concurrency: ${this.config.concurrency}, Delay: ${this.config.delay}ms`);

    const startTime = Date.now();
    
    await this.scrapeAllCombinations();
    this.displayResults();
    await this.saveToCsv();

    const endTime = Date.now();
    console.log(`\nScraping completed in ${((endTime - startTime) / 1000).toFixed(2)} seconds`);
  }
}

// Main execution
async function main() {
  const config = {
    maxCombinations: Infinity, // Scrape all combinations
    concurrency: 2,            // Concurrent requests
    delay: 500,                // Delay between requests in ms
  };

  const scraper = new OptimizedPSUScraper(config);
  await scraper.run();
}

// Handle errors gracefully
main().catch(error => {
  console.error('Scraper failed:', error);
  process.exit(1);
});
