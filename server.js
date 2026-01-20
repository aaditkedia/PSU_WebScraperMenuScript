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
    const csvFiles = fs.readdirSync(__dirname).filter(f => f.startsWith('psu_menu_') && f.endsWith('.csv'));
    
    if (csvFiles.length === 0) {
      console.log('No CSV files found. Please run the scraper first.');
      dataReady = true;
      resolve();
      return;
    }

    const latestFile = csvFiles.sort().pop();
    const filePath = path.join(__dirname, latestFile);
    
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
app.use(express.static('public'));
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

  res.json({
    total: filtered.length,
    items: items,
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
