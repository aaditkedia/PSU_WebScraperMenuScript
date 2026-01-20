let allData = {
  items: [],
  uniqueCampuses: [],
  uniqueDates: [],
  uniqueMeals: [],
  total: 0,
  page: 1,
  pageLimit: 50,
  totalPages: 1
};

let searchTimeout;
const DEBOUNCE_DELAY = 300;

// Initialize
document.addEventListener('DOMContentLoaded', () => {
  loadStats();
  loadMenuData();
  setupEventListeners();
  setupPagination();
});

// Setup event listeners with debouncing
function setupEventListeners() {
  // Debounced search for text inputs
  ['caloriesFilter', 'proteinFilter'].forEach(id => {
    document.getElementById(id).addEventListener('input', () => {
      clearTimeout(searchTimeout);
      searchTimeout = setTimeout(loadMenuData, DEBOUNCE_DELAY);
    });
  });

  // Immediate search for selects
  ['campusFilter', 'dateFilter', 'mealFilter'].forEach(id => {
    document.getElementById(id).addEventListener('change', loadMenuData);
  });

  document.getElementById('searchBtn').addEventListener('click', loadMenuData);
  document.getElementById('resetBtn').addEventListener('click', resetFilters);
}

// Setup pagination
function setupPagination() {
  document.addEventListener('click', (e) => {
    if (e.target.classList.contains('pagination-btn')) {
      allData.page = parseInt(e.target.dataset.page);
      loadMenuData();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });
}

// Load stats
async function loadStats() {
  try {
    const response = await fetch('/api/stats');
    const stats = await response.json();
    
    const statsHtml = `
      <div class="stat-card">
        <h3>Total Items</h3>
        <div class="value">${stats.totalItems.toLocaleString()}</div>
      </div>
      <div class="stat-card">
        <h3>Unique Meals</h3>
        <div class="value">${stats.uniqueMeals}</div>
      </div>
      <div class="stat-card">
        <h3>Campuses</h3>
        <div class="value">${stats.uniqueCampuses}</div>
      </div>
      <div class="stat-card">
        <h3>Unique Items</h3>
        <div class="value">${stats.uniqueItemNames.toLocaleString()}</div>
      </div>
      <div class="stat-card">
        <h3>With Nutrition</h3>
        <div class="value">${stats.itemsWithNutrition.toLocaleString()}</div>
      </div>
    `;
    
    document.getElementById('stats').innerHTML = statsHtml;
  } catch (error) {
    console.error('Error loading stats:', error);
  }
}

// Load menu data with filters and pagination
async function loadMenuData() {
  try {
    const campus = document.getElementById('campusFilter').value;
    const date = document.getElementById('dateFilter').value;
    const meal = document.getElementById('mealFilter').value;
    const maxCalories = document.getElementById('caloriesFilter').value;
    const minProtein = document.getElementById('proteinFilter').value;

    let url = `/api/menu?page=${allData.page}&limit=${allData.pageLimit}`;
    const params = [];
    if (campus) params.push(`campus=${encodeURIComponent(campus)}`);
    if (date) params.push(`date=${encodeURIComponent(date)}`);
    if (meal) params.push(`meal=${encodeURIComponent(meal)}`);
    if (maxCalories) params.push(`maxCalories=${maxCalories}`);
    if (minProtein) params.push(`minProtein=${minProtein}`);
    
    if (params.length > 0) url += '&' + params.join('&');

    document.getElementById('loadingMessage').style.display = 'block';
    document.getElementById('results').innerHTML = '';
    
    const response = await fetch(url);
    const data = await response.json();
    allData = { ...allData, ...data };
    
    // Debug: Check if scores are in the data
    if (data.items && data.items.length > 0) {
      console.log('First item scores:', {
        highProteinScore: data.items[0].highProteinScore,
        weightLossScore: data.items[0].weightLossScore,
        item: data.items[0].item
      });
    }

    // Update filter dropdowns on first load
    if (document.getElementById('campusFilter').children.length <= 1) {
      populateFilters();
    }

    displayResults(data);
    displayPagination(data);
    updateResultsTitle(data.total, data.page, data.pageLimit);
    document.getElementById('loadingMessage').style.display = 'none';
  } catch (error) {
    console.error('Error loading menu data:', error);
    document.getElementById('loadingMessage').innerHTML = '<p>Error loading data</p>';
  }
}

// Populate filter dropdowns once
function populateFilters() {
  if (allData.uniqueCampuses && allData.uniqueCampuses.length > 0) {
    const campusSelect = document.getElementById('campusFilter');
    allData.uniqueCampuses.forEach(campus => {
      const option = document.createElement('option');
      option.value = campus;
      option.textContent = campus;
      campusSelect.appendChild(option);
    });
  }

  if (allData.uniqueDates && allData.uniqueDates.length > 0) {
    const dateSelect = document.getElementById('dateFilter');
    allData.uniqueDates.forEach(date => {
      const option = document.createElement('option');
      option.value = date;
      option.textContent = date;
      dateSelect.appendChild(option);
    });
  }

  if (allData.uniqueMeals && allData.uniqueMeals.length > 0) {
    const mealSelect = document.getElementById('mealFilter');
    allData.uniqueMeals.forEach(meal => {
      const option = document.createElement('option');
      option.value = meal;
      option.textContent = meal;
      mealSelect.appendChild(option);
    });
  }
}

// Display results
function displayResults(data) {
  const resultsDiv = document.getElementById('results');
  
  if (!data.items || data.items.length === 0) {
    resultsDiv.innerHTML = '<div class="no-data"><p>No menu items found matching your filters.</p></div>';
    return;
  }

  const fragment = document.createDocumentFragment();
  data.items.forEach(item => {
    const card = document.createElement('div');
    card.innerHTML = createItemCard(item);
    fragment.appendChild(card.firstElementChild);
  });

  resultsDiv.appendChild(fragment);
}

// Get score category for styling
function getScoreCategory(score) {
  if (score === null || score === undefined) return null;
  if (score >= 80) return 'excellent';
  if (score >= 60) return 'good';
  if (score >= 40) return 'fair';
  return 'poor';
}

// Create item card
function createItemCard(item) {
  const calorieInfo = item.calories ? `${item.calories} cal` : 'N/A';
  const proteinInfo = item.protein ? `${item.protein}g protein` : 'N/A';
  const carbsInfo = item.totalCarb ? `${item.totalCarb}g carbs` : 'N/A';
  const fatInfo = item.totalFat ? `${item.totalFat}g fat` : 'N/A';

  let nutritionHTML = `
    <div class="nutrition-item">
      <strong>Calories</strong>
      <span>${calorieInfo}</span>
    </div>
  `;

  // Add diet scores right after calories - always show if they exist
  if (item.highProteinScore !== null && item.highProteinScore !== undefined && item.highProteinScore >= 0) {
    const proteinCategory = getScoreCategory(item.highProteinScore);
    nutritionHTML += `
      <div class="nutrition-item diet-score-item protein ${proteinCategory || ''}">
        <strong>High Protein Score</strong>
        <span>${Math.round(item.highProteinScore)}</span>
      </div>
    `;
  }
  if (item.weightLossScore !== null && item.weightLossScore !== undefined && item.weightLossScore >= 0) {
    const weightLossCategory = getScoreCategory(item.weightLossScore);
    nutritionHTML += `
      <div class="nutrition-item diet-score-item weightloss ${weightLossCategory || ''}">
        <strong>Weight Loss Score</strong>
        <span>${Math.round(item.weightLossScore)}</span>
      </div>
    `;
  }

  nutritionHTML += `
    <div class="nutrition-item">
      <strong>Protein</strong>
      <span>${proteinInfo}</span>
    </div>
    <div class="nutrition-item">
      <strong>Carbs</strong>
      <span>${carbsInfo}</span>
    </div>
    <div class="nutrition-item">
      <strong>Fat</strong>
      <span>${fatInfo}</span>
    </div>
  `;

  if (item.dietaryFiber) {
    nutritionHTML += `<div class="nutrition-item">
      <strong>Fiber</strong>
      <span>${item.dietaryFiber}g</span>
    </div>`;
  }
  if (item.sugars) {
    nutritionHTML += `<div class="nutrition-item">
      <strong>Sugars</strong>
      <span>${item.sugars}g</span>
    </div>`;
  }
  if (item.sodium) {
    nutritionHTML += `<div class="nutrition-item">
      <strong>Sodium</strong>
      <span>${item.sodium}mg</span>
    </div>`;
  }
  if (item.cholesterol) {
    nutritionHTML += `<div class="nutrition-item">
      <strong>Cholesterol</strong>
      <span>${item.cholesterol}mg</span>
    </div>`;
  }

  return `
    <div class="item-card">
      <h3>${item.item}</h3>
      <div class="meta">
        <span class="badge campus">${item.campus}</span>
        <span class="badge meal">${item.meal}</span>
        <span class="badge date">${item.date}</span>
      </div>
      <div class="nutrition-grid">
        ${nutritionHTML}
      </div>
    </div>
  `;
}

// Display pagination controls
function displayPagination(data) {
  const resultsDiv = document.getElementById('results');
  
  if (data.totalPages <= 1) return;

  const paginationHTML = document.createElement('div');
  paginationHTML.className = 'pagination';
  
  // Previous button
  if (data.page > 1) {
    paginationHTML.innerHTML += `<button class="pagination-btn" data-page="${data.page - 1}">← Previous</button>`;
  }

  // Page numbers
  const startPage = Math.max(1, data.page - 2);
  const endPage = Math.min(data.totalPages, data.page + 2);

  if (startPage > 1) {
    paginationHTML.innerHTML += `<button class="pagination-btn" data-page="1">1</button>`;
    if (startPage > 2) paginationHTML.innerHTML += '<span class="pagination-dots">...</span>';
  }

  for (let i = startPage; i <= endPage; i++) {
    const isActive = i === data.page ? 'active' : '';
    paginationHTML.innerHTML += `<button class="pagination-btn ${isActive}" data-page="${i}">${i}</button>`;
  }

  if (endPage < data.totalPages) {
    if (endPage < data.totalPages - 1) paginationHTML.innerHTML += '<span class="pagination-dots">...</span>';
    paginationHTML.innerHTML += `<button class="pagination-btn" data-page="${data.totalPages}">${data.totalPages}</button>`;
  }

  // Next button
  if (data.page < data.totalPages) {
    paginationHTML.innerHTML += `<button class="pagination-btn" data-page="${data.page + 1}">Next →</button>`;
  }

  resultsDiv.appendChild(paginationHTML);
}

// Update results title with count and pagination info
function updateResultsTitle(total, page, pageLimit) {
  const title = document.getElementById('resultsTitle');
  const start = (page - 1) * pageLimit + 1;
  const end = Math.min(page * pageLimit, total);
  title.textContent = `Menu Items (${start}-${end} of ${total.toLocaleString()})`;
}

// Reset filters
function resetFilters() {
  document.getElementById('campusFilter').value = '';
  document.getElementById('dateFilter').value = '';
  document.getElementById('mealFilter').value = '';
  document.getElementById('caloriesFilter').value = '';
  document.getElementById('proteinFilter').value = '';
  allData.page = 1;
  loadMenuData();
}
