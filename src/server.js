const express = require('express');
const fs = require('fs');
const path = require('path');
const csv = require('csv-parser');

const app = express();
const PORT = 3000;

let menuData = [];
let dataReady = false;
let cachedFilters = {};

// Load the CSV file
function loadMenuData() {
  return new Promise((resolve) => {
    // CSV files are in the root directory (parent of src/)
    const rootDir = path.join(__dirname, '..');
    const csvFiles = fs.readdirSync(rootDir).filter(f => f.startsWith('psu_menu_') && f.endsWith('.csv'));
    
    if (csvFiles.length === 0) {
      console.log('No CSV files found. Please run the scraper first.');
      dataReady = true;
      resolve();
      return;
    }

    const latestFile = csvFiles.sort().pop();
    const filePath = path.join(rootDir, latestFile);
    
    menuData = [];
    fs.createReadStream(filePath)
      .pipe(csv())
      .on('data', (row) => {
        // Handle both capitalized and lowercase headers from CSV
        const date = row.Date || row.date;
        const meal = row.Meal || row.meal;
        const campus = row.Campus || row.campus;
        const item = row.Item || row.item;
        
        if (item && campus && date && meal) {
          const calories = row.Calories || row.calories;
          const protein = row['Protein (g)'] || row.protein;
          const totalFat = row['Total Fat (g)'] || row.totalFat;
          const totalCarb = row['Total Carbohydrates (g)'] || row.totalCarb;
          const dietaryFiber = row['Dietary Fiber (g)'] || row.dietaryFiber;
          const sugars = row.Sugars || row.sugars;
          const sodium = row['Sodium (mg)'] || row.sodium;
          const cholesterol = row['Cholesterol (mg)'] || row.cholesterol;
          
          const highProteinScore = row['High Protein Score'] || row.highProteinScore;
          const weightLossScore = row['Weight Loss Score'] || row.weightLossScore;
          
          const cleanRow = {
            date: date,
            meal: meal,
            campus: campus,
            item: item.trim(),
            calories: calories && calories !== 'N/A' ? parseInt(calories) : null,
            protein: protein && protein !== 'N/A' ? parseFloat(protein) : null,
            totalFat: totalFat && totalFat !== 'N/A' ? parseFloat(totalFat) : null,
            totalCarb: totalCarb && totalCarb !== 'N/A' ? parseFloat(totalCarb) : null,
            dietaryFiber: dietaryFiber && dietaryFiber !== 'N/A' ? parseFloat(dietaryFiber) : null,
            sugars: sugars && sugars !== 'N/A' ? parseFloat(sugars) : null,
            sodium: sodium && sodium !== 'N/A' ? parseInt(sodium) : null,
            cholesterol: cholesterol && cholesterol !== 'N/A' ? parseInt(cholesterol) : null,
            servingSize: (row['Serving Size'] || row.servingSize) || 'N/A',
            // Read scores from CSV if they exist, otherwise will be calculated later
            highProteinScore: highProteinScore && highProteinScore !== 'N/A' ? parseInt(highProteinScore) : undefined,
            weightLossScore: weightLossScore && weightLossScore !== 'N/A' ? parseInt(weightLossScore) : undefined,
          };
          menuData.push(cleanRow);
        }
      })
      .on('end', () => {
        buildFilterCache();
        console.log(`✅ Loaded ${menuData.length} menu items from ${latestFile}`);
        dataReady = true;
        resolve();
      })
      .on('error', (error) => {
        console.error('Error reading CSV:', error);
        dataReady = true;
        resolve();
      });
  });
}

// Build cached filter data for fast lookups
function buildFilterCache() {
  const campuses = new Set();
  const dates = new Set();
  const meals = new Set();

  menuData.forEach(item => {
    campuses.add(item.campus);
    dates.add(item.date);
    meals.add(item.meal);
  });

  cachedFilters = {
    campuses: Array.from(campuses).sort(),
    dates: Array.from(dates).sort(),
    meals: Array.from(meals).sort(),
  };
}

// Parse serving size to extract weight in grams
// Handles formats like "200g", "7 oz", "1 cup", "150 grams", etc.
function parseServingSize(servingSize) {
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
// Rewards: High protein content, good protein-to-calorie ratio, moderate calories, larger serving sizes (more filling)
function calculateHighProteinScore(item) {
  // Return 0 if no protein data (can't score without protein)
  if (!item.protein) return 0;
  
  let score = 0;
  
  // Protein content (0-35 points)
  // Excellent: 30g+ (35pts), Good: 20-30g (25pts), Fair: 15-20g (18pts), Poor: <15g (10pts)
  if (item.protein >= 30) score += 35;
  else if (item.protein >= 20) score += 25;
  else if (item.protein >= 15) score += 18;
  else if (item.protein >= 10) score += 10;
  else score += 5;
  
  // Protein-to-calorie ratio (0-30 points)
  // Ideal: 0.15+ g protein per calorie (30pts), Good: 0.10-0.15 (22pts), Fair: 0.07-0.10 (12pts)
  if (item.calories && item.calories > 0) {
    const proteinRatio = item.protein / item.calories;
    if (proteinRatio >= 0.15) score += 30;
    else if (proteinRatio >= 0.10) score += 22;
    else if (proteinRatio >= 0.07) score += 12;
    else if (proteinRatio >= 0.05) score += 6;
  }
  
  // Serving size / Satiety factor (0-20 points)
  // Larger serving sizes with good protein = more filling = better
  const servingSizeGrams = parseServingSize(item.servingSize);
  if (servingSizeGrams) {
    // Calculate protein density per serving size
    const proteinPerGram = item.protein / servingSizeGrams;
    // Larger servings (200g+) with decent protein are more filling
    if (servingSizeGrams >= 200 && proteinPerGram >= 0.1) score += 20;
    else if (servingSizeGrams >= 150 && proteinPerGram >= 0.08) score += 15;
    else if (servingSizeGrams >= 100 && proteinPerGram >= 0.06) score += 10;
    else if (servingSizeGrams >= 50) score += 5;
  }
  
  // Moderate calories bonus (0-10 points)
  // Ideal range: 300-600 calories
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
// Rewards: Low calories, high protein, high fiber, low sugar, low fat, low sodium
// Also rewards larger serving sizes with low calorie density (more filling)
function calculateWeightLossScore(item) {
  let score = 0;
  
  // Low calories (0-25 points)
  // Excellent: <300 cal (25pts), Good: 300-400 (20pts), Fair: 400-500 (12pts), High: 500-600 (4pts)
  if (item.calories) {
    if (item.calories < 300) score += 25;
    else if (item.calories <= 400) score += 20;
    else if (item.calories <= 500) score += 12;
    else if (item.calories <= 600) score += 4;
    else score -= 5; // Penalty for very high calories
    
    // Calorie density / Serving size factor (0-20 points)
    // Larger serving sizes with low calories = more filling = better for weight loss
    const servingSizeGrams = parseServingSize(item.servingSize);
    if (servingSizeGrams && servingSizeGrams > 0) {
      const calorieDensity = item.calories / servingSizeGrams; // calories per gram
      // Low calorie density (<1.5 cal/g) with larger servings is ideal
      if (servingSizeGrams >= 200 && calorieDensity < 1.5) score += 20;
      else if (servingSizeGrams >= 150 && calorieDensity < 2.0) score += 15;
      else if (servingSizeGrams >= 100 && calorieDensity < 2.5) score += 10;
      else if (servingSizeGrams >= 50 && calorieDensity < 3.0) score += 5;
      // Penalty for very high calorie density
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
    else if (item.sugars > 25) score -= 5; // Penalty for high sugar
  }
  
  // Low fat (0-5 points)
  if (item.totalFat !== null && item.totalFat !== undefined) {
    if (item.totalFat < 10) score += 5;
    else if (item.totalFat < 15) score += 3;
    else if (item.totalFat < 20) score += 2;
    else if (item.totalFat > 30) score -= 3; // Penalty for high fat
  }
  
  // Low sodium (0-5 points)
  if (item.sodium !== null && item.sodium !== undefined) {
    if (item.sodium < 300) score += 5;
    else if (item.sodium < 500) score += 3;
    else if (item.sodium > 1000) score -= 3; // Penalty for very high sodium
  }
  
  return Math.max(0, Math.min(100, Math.round(score)));
}

// Add scores to menu items (only calculate if not already present from CSV)
function addScoresToItems(items) {
  return items.map(item => ({
    ...item,
    highProteinScore: item.highProteinScore !== undefined ? item.highProteinScore : calculateHighProteinScore(item),
    weightLossScore: item.weightLossScore !== undefined ? item.weightLossScore : calculateWeightLossScore(item)
  }));
}

// Optimized filtering function
function filterItems(campus, date, meal, maxCalories, minProtein) {
  let filtered = menuData;

  // Early exit optimizations - check most restrictive filters first
  if (campus) {
    filtered = filtered.filter(item => item.campus.includes(campus));
    if (filtered.length === 0) return [];
  }
  
  if (meal) {
    filtered = filtered.filter(item => item.meal === meal);
    if (filtered.length === 0) return [];
  }

  if (date) {
    filtered = filtered.filter(item => item.date.includes(date));
    if (filtered.length === 0) return [];
  }
  
  if (maxCalories) {
    const max = parseInt(maxCalories);
    filtered = filtered.filter(item => item.calories === null || item.calories <= max);
  }
  
  if (minProtein) {
    const min = parseFloat(minProtein);
    filtered = filtered.filter(item => item.protein === null || item.protein >= min);
  }

  return filtered;
}

// Middleware
// Public folder is in root directory (parent of src/)
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(express.json());

// Routes
app.get('/api/menu', (req, res) => {
  if (!dataReady) {
    return res.json({ total: 0, items: [], uniqueCampuses: [], uniqueDates: [], uniqueMeals: [] });
  }

  const { campus, date, meal, maxCalories, minProtein, page = 1, limit = 50 } = req.query;
  
  const filtered = filterItems(campus, date, meal, maxCalories, minProtein);
  
  // Pagination
  const pageNum = Math.max(1, parseInt(page) || 1);
  const pageLimit = Math.min(100, Math.max(10, parseInt(limit) || 50));
  const start = (pageNum - 1) * pageLimit;
  const items = filtered.slice(start, start + pageLimit);
  const totalPages = Math.ceil(filtered.length / pageLimit);

  // Add diet scores to items
  const itemsWithScores = addScoresToItems(items);

  res.json({
    total: filtered.length,
    items: itemsWithScores,
    page: pageNum,
    pageLimit: pageLimit,
    totalPages: totalPages,
    uniqueCampuses: cachedFilters.campuses,
    uniqueDates: cachedFilters.dates,
    uniqueMeals: cachedFilters.meals,
  });
});

app.get('/api/stats', (req, res) => {
  res.json({
    totalItems: menuData.length,
    uniqueCampuses: cachedFilters.campuses.length,
    uniqueDates: cachedFilters.dates.length,
    uniqueMeals: cachedFilters.meals.length,
    uniqueItemNames: new Set(menuData.map(item => item.item)).size,
    itemsWithNutrition: menuData.filter(item => item.calories !== null).length,
  });
});

// Start server
(async () => {
  await loadMenuData();
  app.listen(PORT, () => {
    console.log(`🍽️  PSU Menu Web App running at http://localhost:${PORT}`);
    console.log(`Press Ctrl+C to stop`);
  });
})();
