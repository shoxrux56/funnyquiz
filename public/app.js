// ═══════════════════════════════════════════════
//  Funny AI Quiz — app.js v2
//  Professional UX: smooth add/remove, AJAX only
// ═══════════════════════════════════════════════

// ── State ────────────────────────────────────────
const state = {
  questions:   [],   // { id, question_text, image_path, options[], correct_index, roast_comment, explanation }
  uploadedUrl: null,
  nextId:      1,
};

// ── DOM refs ──────────────────────────────────────
const topicInput    = document.getElementById('topicInput');
const questionInput = document.getElementById('questionInput');
const dropzone      = document.getElementById('dropzone');
const fileInput     = document.getElementById('fileInput');
const imagePreview  = document.getElementById('imagePreview');
const removeImgBtn  = document.getElementById('removeImg');
const generateBtn   = document.getElementById('generateBtn');
const generateTxt   = document.getElementById('generateBtnText');
const questionsList = document.getElementById('questionsList');
const finalizeBar   = document.getElementById('finalizeBar');
const finalizeBtn   = document.getElementById('finalizeBtn');
const qCount        = document.getElementById('qCount');
const shareModal    = document.getElementById('shareModal');
const shareLink     = document.getElementById('shareLink');
const copyBtn       = document.getElementById('copyBtn');
const copyFeedback  = document.getElementById('copyFeedback');
const openQuizBtn   = document.getElementById('openQuizBtn');
const newQuizBtn    = document.getElementById('newQuizBtn');

// ══════════════════════════════════════════════════
//  DRAG & DROP IMAGE UPLOAD
// ══════════════════════════════════════════════════
dropzone.addEventListener('click', (e) => {
  if (e.target === removeImgBtn) return;
  fileInput.click();
});
fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) handleImageFile(fileInput.files[0]);
});
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  const file = e.dataTransfer.files[0];
  if (file && file.type.startsWith('image/')) handleImageFile(file);
});
removeImgBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  clearImageUpload();
});

async function handleImageFile(file) {
  // Instant local preview
  const reader = new FileReader();
  reader.onload = (ev) => {
    imagePreview.src = ev.target.result;
    imagePreview.hidden = false;
    removeImgBtn.hidden = false;
    dropzone.querySelector('.dz-inner').style.display = 'none';
  };
  reader.readAsDataURL(file);

  // Upload to server
  try {
    const fd = new FormData();
    fd.append('image', file);
    const res = await fetch('/api/upload', { method: 'POST', body: fd });
    const data = await res.json();
    state.uploadedUrl = data.url;
  } catch (err) {
    showToast('❌ Rasm yuklanmadi. Server bilan aloqa yo\'q.');
  }
}

function clearImageUpload() {
  state.uploadedUrl = null;
  imagePreview.src = '';
  imagePreview.hidden = true;
  removeImgBtn.hidden = true;
  dropzone.querySelector('.dz-inner').style.display = '';
  fileInput.value = '';
}

// ══════════════════════════════════════════════════
//  COUNT SELECTOR
// ══════════════════════════════════════════════════
let selectedCount = 10;    // default
let selectedHumor = 'balanced'; // default: aralash
let selectedVisionFile = null;  // OCR uchun rasm fayli

// Count tugmalari
document.querySelectorAll('.count-btn:not(.humor-btn)').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.count-btn:not(.humor-btn)').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    selectedCount = parseInt(btn.dataset.count);
  });
});

// Humor level tugmalari
document.querySelectorAll('.humor-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.humor-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    selectedHumor = btn.dataset.humor;
  });
});

// Vision / OCR rasm yuklash
const visionFileInput  = document.getElementById('visionFileInput');
const visionBtnText    = document.getElementById('visionBtnText');
const visionClearBtn   = document.getElementById('visionClearBtn');
const visionPreviewWrap= document.getElementById('visionPreviewWrap');
const visionPreviewImg = document.getElementById('visionPreviewImg');

if (visionFileInput) {
  visionFileInput.addEventListener('change', () => {
    const file = visionFileInput.files[0];
    if (!file) return;
    selectedVisionFile = file;
    visionBtnText.textContent = '✅ ' + file.name.slice(0, 20);
    visionClearBtn.hidden = false;
    // Preview
    const reader = new FileReader();
    reader.onload = e => {
      visionPreviewImg.src = e.target.result;
      visionPreviewWrap.style.display = 'block';
    };
    reader.readAsDataURL(file);
    showToast('📸 Rasm tanlandi — AI rasmdagi matnni o`qib savol tuzadi', 3000);
  });
}

if (visionClearBtn) {
  visionClearBtn.addEventListener('click', () => {
    selectedVisionFile = null;
    visionFileInput.value = '';
    visionBtnText.textContent = '🖼 Rasm yuklash';
    visionClearBtn.hidden = true;
    visionPreviewWrap.style.display = 'none';
  });
}

// ══════════════════════════════════════════════════
//  BULK GENERATE — mavzu asosida N ta savol
// ══════════════════════════════════════════════════
const bulkGenerateBtn = document.getElementById('bulkGenerateBtn');
const bulkGenerateTxt = document.getElementById('bulkGenerateTxt');

bulkGenerateBtn.addEventListener('click', async () => {
  const topic = topicInput.value.trim();
  if (!topic) {
    showToast('⚠️ Avval viktorina mavzusini kiriting!');
    topicInput.focus();
    return;
  }

  // Progress UI
  bulkGenerateBtn.classList.add('loading');
  bulkGenerateTxt.textContent = `AI ${selectedCount} ta savol yozmoqda…`;
  showProgress(0, selectedCount);

  // Fake progress animation (real javob kelgunga qadar)
  const progressTimer = animateProgress(selectedCount);

  try {
    // Vision fayli bo'lsa FormData, bo'lmasa JSON
    let fetchOptions;
    if (selectedVisionFile) {
      const fd = new FormData();
      fd.append('topic',       topic);
      fd.append('count',       String(selectedCount));
      fd.append('humor_level', selectedHumor);
      fd.append('image',       selectedVisionFile);
      fetchOptions = { method: 'POST', body: fd };
    } else {
      fetchOptions = {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ topic, count: selectedCount, humor_level: selectedHumor }),
      };
    }

    const res = await fetch('/api/generate-options', fetchOptions);

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'Server xatolik');
    }

    const data = await res.json();
    // data => { questions: [...], _mock? }

    clearInterval(progressTimer);
    hideProgress();

    if (!data.questions || data.questions.length === 0) {
      throw new Error('AI hech qanday savol yaratmadi.');
    }

    if (data._mock) {
      showToast('⚠️ AI hozir charchagan — namunaviy savollar ko\'rsatilmoqda', 4000);
    }

    // Barcha savollarni kartochka sifatida qo'shish
    let delay = 0;
    for (const q of data.questions) {
      setTimeout(() => {
        addQuestion({
          id:            state.nextId++,
          question_text: q.question_text,
          image_path:    null,
          options:       q.options,
          correct_index: q.correct_index,
          roast_comment: q.roast_comment,
          explanation:   q.explanation,
        });
      }, delay);
      delay += 60; // har bir karta 60ms kechikib chiqadi
    }

    showToast(`✅ ${data.questions.length} ta savol yaratildi!`, 3000);

  } catch (err) {
    clearInterval(progressTimer);
    hideProgress();
    showToast('❌ ' + err.message);
  } finally {
    bulkGenerateBtn.classList.remove('loading');
    bulkGenerateTxt.textContent = 'Mavzu bo\'yicha savollar yaratish';
  }
});

// ── Progress helpers ─────────────────────────────
function showProgress(current, total) {
  let el = document.getElementById('genProgress');
  if (!el) {
    el = document.createElement('div');
    el.id = 'genProgress';
    el.className = 'gen-progress';
    el.innerHTML = `
      <div class="gen-progress-bar-wrap">
        <div class="gen-progress-bar" id="genProgressBar" style="width:0%"></div>
      </div>
      <span class="gen-progress-label" id="genProgressLabel">0 / ${total}</span>
    `;
    // Topic section'dan keyin qo'sh
    document.querySelector('.topic-section').after(el);
  }
  updateProgress(current, total);
}

function updateProgress(current, total) {
  const bar   = document.getElementById('genProgressBar');
  const label = document.getElementById('genProgressLabel');
  if (bar)   bar.style.width = `${Math.round((current / total) * 100)}%`;
  if (label) label.textContent = `${current} / ${total}`;
}

function hideProgress() {
  const el = document.getElementById('genProgress');
  if (el) {
    el.style.opacity = '0';
    el.style.transform = 'translateY(-8px)';
    el.style.transition = 'opacity .3s, transform .3s';
    setTimeout(() => el.remove(), 350);
  }
}

function animateProgress(total) {
  let current = 0;
  return setInterval(() => {
    // Sekin tezlik: 90%'gacha boradi, oxiri real javob tugagach
    const target = total * 0.88;
    if (current < target) {
      current = Math.min(current + Math.random() * 1.2 + 0.3, target);
      updateProgress(Math.floor(current), total);
    }
  }, 300);
}

// ══════════════════════════════════════════════════
//  YAKKA AI GENERATE — bitta savol uchun variantlar
// ══════════════════════════════════════════════════
generateBtn.addEventListener('click', async () => {
  const questionText = questionInput.value.trim();
  if (!questionText) {
    showToast('⚠️ Avval savol matnini yozing!');
    return;
  }

  generateBtn.classList.add('loading');
  generateTxt.textContent = 'AI fikrlayapti…';

  try {
    const body = { question_text: questionText };
    if (state.uploadedUrl) body.image_description = `Yuklangan rasm: ${state.uploadedUrl}`;

    const res = await fetch('/api/generate-options', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errData = await res.json();
      throw new Error(errData.error || 'API xatolik');
    }

    const data = await res.json();
    // data => { options:[], correct_index:N, roast:'', explanation:'' }

    addQuestion({
      id:            state.nextId++,
      question_text: questionText,
      image_path:    state.uploadedUrl,
      options:       data.options,
      correct_index: data.correct_index,
      roast_comment: data.roast,
      explanation:   data.explanation,
    });

    questionInput.value = '';
    clearImageUpload();
    questionInput.focus();

  } catch (err) {
    showToast('❌ AI xatolik: ' + err.message);
  } finally {
    generateBtn.classList.remove('loading');
    generateTxt.textContent = 'AI bilan variantlar yaratish';
  }
});

// ══════════════════════════════════════════════════
//  QUESTION CARD — Qo'shish
// ══════════════════════════════════════════════════
function addQuestion(q) {
  state.questions.push(q);
  renderQuestionCard(q);
  updateFinalizeBar();
}

function renderQuestionCard(q) {
  const letters = ['A', 'B', 'C', 'D'];

  const card = document.createElement('div');
  card.className = 'q-card';
  card.dataset.qid = q.id;

  card.innerHTML = `
    <div class="q-card-header">
      <span class="q-num">Savol #${q.id}</span>
      <textarea class="q-text-edit" rows="2">${escHtml(q.question_text)}</textarea>
      <button class="q-delete" title="O'chirish" aria-label="O'chirish">🗑</button>
    </div>

    ${q.image_path
      ? `<img class="q-image" src="${escHtml(q.image_path)}" alt="Savol rasmi"/>`
      : ''}

    <div class="q-options">
      ${q.options.map((opt, i) => `
        <label class="q-option${i === q.correct_index ? ' correct' : ''}">
          <input type="radio" name="correct_${q.id}" value="${i}"
            ${i === q.correct_index ? 'checked' : ''}/>
          <span class="opt-letter">${letters[i]}</span>
          <input class="opt-text" type="text" value="${escHtml(opt)}"
            placeholder="Variant ${letters[i]}"/>
        </label>
      `).join('')}
    </div>

    <div class="q-meta">
      <div class="q-meta-row">
        <span class="q-meta-label">🔥 Roast</span>
        <input class="q-meta-val roast-val" type="text"
          value="${escHtml(q.roast_comment || '')}"
          placeholder="Xato javob uchun kulgili izoh…"/>
      </div>
      <div class="q-meta-row">
        <span class="q-meta-label">💡 Izoh</span>
        <input class="q-meta-val" type="text"
          value="${escHtml(q.explanation || '')}"
          placeholder="To'g'ri javob tushuntirilishi…"/>
      </div>
    </div>
  `;

  // ── Event listeners ─────────────────────────

  // To'g'ri javobni belgilash
  card.querySelectorAll('input[type=radio]').forEach((radio) => {
    radio.addEventListener('change', () => {
      const idx = parseInt(radio.value);
      updateField(q.id, 'correct_index', idx);
      card.querySelectorAll('.q-option')
        .forEach((el, i) => el.classList.toggle('correct', i === idx));
    });
  });

  // Savol matnini tahrirlash
  card.querySelector('.q-text-edit')
    .addEventListener('input', (e) => updateField(q.id, 'question_text', e.target.value));

  // Variantlarni tahrirlash
  card.querySelectorAll('.opt-text')
    .forEach((inp, i) => inp.addEventListener('input', (e) => updateOption(q.id, i, e.target.value)));

  // Meta fields
  const metaFields = card.querySelectorAll('.q-meta-val');
  metaFields[0].addEventListener('input', (e) => updateField(q.id, 'roast_comment', e.target.value));
  metaFields[1].addEventListener('input', (e) => updateField(q.id, 'explanation', e.target.value));

  // ── O'chirish: silliq fade-out + slide-up ──
  card.querySelector('.q-delete').addEventListener('click', () => {
    removeQuestion(q.id, card);
  });

  questionsList.appendChild(card);

  // Smooth scroll to new card
  setTimeout(() => card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 80);
}

// ── State helpers ───────────────────────────────
function updateField(id, field, val) {
  const q = state.questions.find(q => q.id === id);
  if (q) q[field] = val;
}
function updateOption(id, index, val) {
  const q = state.questions.find(q => q.id === id);
  if (q) q.options[index] = val;
}

// ── O'chirish — fade out, then remove from DOM and state ──
function removeQuestion(id, cardEl) {
  // Animate out
  cardEl.classList.add('removing');
  cardEl.addEventListener('animationend', () => {
    cardEl.remove();
    state.questions = state.questions.filter(q => q.id !== id);
    // Re-number visible cards
    renumberCards();
    updateFinalizeBar();
  }, { once: true });
}

function renumberCards() {
  questionsList.querySelectorAll('.q-card').forEach((card, i) => {
    const numEl = card.querySelector('.q-num');
    if (numEl) numEl.textContent = `Savol #${i + 1}`;
  });
}

function updateFinalizeBar() {
  const n = state.questions.length;
  finalizeBar.hidden = n === 0;
  qCount.textContent = `${n} ta savol tayyor`;
}

// ══════════════════════════════════════════════════
//  FINALIZE — faqat ekrandagi savollarni saqlash
// ══════════════════════════════════════════════════
finalizeBtn.addEventListener('click', async () => {
  const topic = topicInput.value.trim();
  if (!topic) {
    showToast('⚠️ Avval viktorina mavzusini kiriting!');
    topicInput.focus();
    return;
  }
  if (state.questions.length === 0) {
    showToast('⚠️ Kamida 1 ta savol qo\'shing!');
    return;
  }

  finalizeBtn.classList.add('loading');
  finalizeBtn.textContent = '⏳ Saqlanmoqda…';

  // Faqat ekranda qolgan, statedagi savollarni yubor
  const questionsPayload = state.questions.map(q => ({
    question_text:  q.question_text,
    image_path:     q.image_path || null,
    options:        q.options,
    correct_answer: q.options[q.correct_index],
    roast_comment:  q.roast_comment || '',
    explanation:    q.explanation || '',
  }));

  try {
    const res = await fetch('/api/finalize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic, questions: questionsPayload }),
    });
    if (!res.ok) {
      const errData = await res.json();
      throw new Error(errData.error || 'Server xatolik');
    }
    const { share_id } = await res.json();

    const link = `${location.origin}/quiz.html?id=${share_id}`;
    shareLink.textContent = link;
    openQuizBtn.href = link;
    shareModal.hidden = false;

  } catch (err) {
    showToast('❌ Saqlashda xatolik: ' + err.message);
  } finally {
    finalizeBtn.classList.remove('loading');
    finalizeBtn.textContent = '🚀 Tayyor — Saqlash';
  }
});

// ── Copy link ──────────────────────────────────
copyBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(shareLink.textContent);
    copyFeedback.classList.add('show');
    copyBtn.textContent = '✅ Nusxalandi';
    setTimeout(() => {
      copyFeedback.classList.remove('show');
      copyBtn.textContent = '📋 Nusxa';
    }, 2200);
  } catch {
    showToast('Linkni qo\'lda nusxalang.');
  }
});

// ── New quiz ────────────────────────────────────
newQuizBtn.addEventListener('click', () => location.reload());

// ── Close modal on backdrop click ───────────────
shareModal.addEventListener('click', (e) => {
  if (e.target === shareModal) shareModal.hidden = true;
});

// ══════════════════════════════════════════════════
//  UTILITIES
// ══════════════════════════════════════════════════
function escHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg, duration = 3000) {
  // Remove existing toast
  document.querySelectorAll('.toast').forEach(t => t.remove());

  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  Object.assign(t.style, {
    position: 'fixed',
    bottom: '100px',
    left: '50%',
    transform: 'translateX(-50%) translateY(10px)',
    background: 'rgba(12,12,24,.97)',
    border: '1px solid rgba(180,79,255,.45)',
    boxShadow: '0 0 24px rgba(180,79,255,.25), 0 8px 24px rgba(0,0,0,.4)',
    color: '#eeeef8',
    padding: '.7rem 1.3rem',
    borderRadius: '10px',
    fontSize: '.88rem',
    fontFamily: "'DM Sans', sans-serif",
    zIndex: '9999',
    whiteSpace: 'nowrap',
    opacity: '0',
    transition: 'opacity .25s ease, transform .25s ease',
    backdropFilter: 'blur(12px)',
  });
  document.body.appendChild(t);

  // Animate in
  requestAnimationFrame(() => {
    t.style.opacity = '1';
    t.style.transform = 'translateX(-50%) translateY(0)';
  });

  // Animate out
  setTimeout(() => {
    t.style.opacity = '0';
    t.style.transform = 'translateX(-50%) translateY(8px)';
    setTimeout(() => t.remove(), 300);
  }, duration);
}