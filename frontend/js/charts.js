/**
 * Chart.js wrapper with clean HTML5 Canvas fallback if Chart.js CDN cannot load offline.
 */
const chartInstances = new Map();

export function destroyChart(canvasId) {
  const existing = chartInstances.get(canvasId);
  if (existing && typeof existing.destroy === 'function') {
    existing.destroy();
  }
  chartInstances.delete(canvasId);
}

function drawFallbackBarOrLine(canvas, labels, values, { color = '#F47B35' } = {}) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const width = canvas.parentElement?.clientWidth || 400;
  const height = 220;
  canvas.width = width;
  canvas.height = height;
  ctx.clearRect(0, 0, width, height);

  if (!labels.length) {
    ctx.fillStyle = '#64748b';
    ctx.font = '13px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('No recorded database activity yet', width / 2, height / 2);
    return;
  }

  const maxVal = Math.max(1, ...values);
  const padL = 42;
  const padR = 16;
  const padB = 34;
  const padT = 16;
  const plotW = Math.max(40, width - padL - padR);
  const plotH = Math.max(40, height - padT - padB);
  const barW = Math.max(10, Math.min(44, plotW / labels.length - 10));

  ctx.strokeStyle = '#e5e9f2';
  ctx.beginPath();
  ctx.moveTo(padL, padT + plotH);
  ctx.lineTo(width - padR, padT + plotH);
  ctx.stroke();

  labels.forEach((lbl, idx) => {
    const val = values[idx] || 0;
    const h = (val / maxVal) * plotH;
    const x = padL + (plotW / labels.length) * idx + (plotW / labels.length - barW) / 2;
    const y = padT + plotH - h;
    ctx.fillStyle = color;
    ctx.fillRect(x, y, barW, h);

    ctx.fillStyle = '#475569';
    ctx.font = '11px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(String(lbl).slice(0, 10), x + barW / 2, height - 12);
    ctx.fillText(String(val), x + barW / 2, Math.max(12, y - 4));
  });
}

export function renderBarOrLineChart(
  canvasId,
  { type = 'bar', labels = [], data = [], label = 'Count', color = '#F47B35' }
) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  destroyChart(canvasId);

  if (typeof window.Chart !== 'function') {
    drawFallbackBarOrLine(canvas, labels, data, { color });
    return;
  }

  if (!labels.length) {
    drawFallbackBarOrLine(canvas, [], [], { color });
    return;
  }

  const chart = new window.Chart(canvas, {
    type,
    data: {
      labels,
      datasets: [
        {
          label,
          data,
          backgroundColor: type === 'line' ? 'rgba(244, 123, 53, 0.16)' : color,
          borderColor: color,
          borderWidth: 2,
          borderRadius: type === 'bar' ? 6 : 0,
          tension: 0.3,
          fill: type === 'line',
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        y: { beginAtZero: true, grid: { color: '#f1f5f9' } },
        x: { grid: { display: false } },
      },
    },
  });
  chartInstances.set(canvasId, chart);
}

export function renderDoughnutChart(
  canvasId,
  { labels = [], data = [], colors = ['#16a34a', '#f59e0b', '#dc2626', '#64748b', '#F47B35', '#0f172a'] }
) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  destroyChart(canvasId);

  const total = data.reduce((s, n) => s + Number(n || 0), 0);
  if (total === 0 || typeof window.Chart !== 'function') {
    drawFallbackBarOrLine(canvas, total ? labels : [], total ? data : [], { color: '#0f172a' });
    return;
  }

  const chart = new window.Chart(canvas, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [
        {
          data,
          backgroundColor: colors.slice(0, labels.length),
          borderWidth: 2,
          borderColor: '#ffffff',
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'bottom',
          labels: { boxWidth: 12, font: { size: 11 } },
        },
      },
    },
  });
  chartInstances.set(canvasId, chart);
}
