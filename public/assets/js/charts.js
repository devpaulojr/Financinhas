/**
 * Financinhas — charts.js
 * ---------------------------------------------------------------------------
 * Gráficos em SVG nativo, sem bibliotecas externas (CSP script-src 'self').
 *  - Barras finas (<= 24px) com ponta arredondada de 4px e base reta;
 *  - linhas de 2px, marcadores >= 8px com anel na cor da superfície;
 *  - grade em linhas finas e recessivas; eixo zero destacado;
 *  - tooltip por mês (valor em destaque, rótulo secundário), também pelo
 *    teclado (setas ← → sobre o gráfico focado);
 *  - redesenho responsivo via ResizeObserver (texto sempre nítido).
 * Todo texto entra por textContent (dom.js): rótulos vindos da API são dados.
 */

import { svg, el, clear } from './dom.js';

const css = (name, fallback) => {
  if (typeof document === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
};

export const COLORS = {
  get surface() { return css('--dash-surface', '#1d2231'); },
  get grid() { return css('--chart-grid', '#2b3246'); },
  get axis() { return css('--chart-axis', '#4a5370'); },
  get positive() { return css('--positive', '#22c55e'); },
  get negative() { return css('--negative', '#ef4444'); },
  get series1() { return css('--series-1', '#7c83fd'); },
  get series2() { return css('--series-2', '#e76624'); },
  get series3() { return css('--series-3', '#00a888'); },
  get target() { return css('--series-target', '#e2e8f0'); },
  get text() { return css('--dash-text', '#e2e8f0'); },
};

/* ------------------------------------------------------------------------ */
/* Tooltip compartilhado                                                     */
/* ------------------------------------------------------------------------ */

let tooltipElement = null;

export function setTooltipElement(element) {
  tooltipElement = element;
}

/**
 * @param {{x: number, y: number, title?: string, rows?: {value: string, label?: string, color?: string, kind?: 'bar'|'line'}[], note?: string}} content
 */
export function showTooltip({ x, y, title, rows = [], note }) {
  if (!tooltipElement) return;
  clear(tooltipElement);
  if (title) tooltipElement.append(el('div', { class: 'chart-tooltip__title', text: title }));
  for (const row of rows) {
    tooltipElement.append(el('div', { class: 'chart-tooltip__row' },
      el('span', {
        class: ['chart-tooltip__key', row.kind === 'bar' ? 'chart-tooltip__key--rect' : null],
        style: { background: row.color ?? COLORS.target },
      }),
      el('span', { class: 'chart-tooltip__value', text: row.value }),
      row.label ? el('span', { class: 'chart-tooltip__label', text: row.label }) : null));
  }
  if (note) tooltipElement.append(el('div', { class: 'chart-tooltip__note', text: note }));
  tooltipElement.hidden = false;

  const box = tooltipElement.getBoundingClientRect();
  const gap = 14;
  let left = x + gap;
  let top = y - box.height - gap;
  if (left + box.width > window.innerWidth - 8) left = x - box.width - gap;
  if (left < 8) left = 8;
  if (top < 8) top = y + gap;
  if (top + box.height > window.innerHeight - 8) top = window.innerHeight - box.height - 8;
  tooltipElement.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}

export function hideTooltip() {
  if (tooltipElement) tooltipElement.hidden = true;
}

/* ------------------------------------------------------------------------ */
/* Escalas e geometria                                                       */
/* ------------------------------------------------------------------------ */

function niceStep(rough) {
  if (!(rough > 0)) return 1;
  const exponent = Math.floor(Math.log10(rough));
  const base = 10 ** exponent;
  const fraction = rough / base;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
  return nice * base;
}

/** Escala "redonda" que inclui o zero, com ~tickCount intervalos. */
export function niceScale(minValue, maxValue, tickCount = 4) {
  let min = Math.min(0, minValue);
  let max = Math.max(0, maxValue);
  if (min === max) max = min + 1;
  const step = niceStep((max - min) / tickCount);
  min = Math.floor(min / step) * step;
  max = Math.ceil(max / step) * step;
  const ticks = [];
  for (let value = min; value <= max + step / 2; value += step) ticks.push(Math.round(value * 1e6) / 1e6);
  return { min, max, step, ticks };
}

/** Coluna com ponta arredondada (4px) do lado do dado e base reta. */
function columnPath(x, baseY, valueY, width, radius = 4) {
  const height = Math.abs(valueY - baseY);
  if (height < 0.75) return null;
  const r = Math.min(radius, width / 2, height);
  if (valueY < baseY) {
    return `M${x},${baseY}V${valueY + r}A${r},${r} 0 0 1 ${x + r},${valueY}H${x + width - r}A${r},${r} 0 0 1 ${x + width},${valueY + r}V${baseY}Z`;
  }
  return `M${x},${baseY}V${valueY - r}A${r},${r} 0 0 0 ${x + r},${valueY}H${x + width - r}A${r},${r} 0 0 0 ${x + width},${valueY - r}V${baseY}Z`;
}

/* ------------------------------------------------------------------------ */
/* Responsividade                                                            */
/* ------------------------------------------------------------------------ */

const registry = new WeakMap();
let resizeObserver = null;

function mount(container, draw) {
  registry.set(container, { draw, width: container.clientWidth });
  if (!resizeObserver && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const record = registry.get(entry.target);
        if (!record) continue;
        const width = Math.round(entry.contentRect.width);
        if (width === 0 || width === record.width) continue;
        record.width = width;
        requestAnimationFrame(() => record.draw());
      }
    });
  }
  resizeObserver?.observe(container);
  draw();
}

function emptyState(container, text) {
  clear(container);
  container.append(el('div', { class: 'chart-empty', text }));
}

/* ------------------------------------------------------------------------ */
/* Gráfico de colunas + linhas (meses no eixo X)                             */
/* ------------------------------------------------------------------------ */

/**
 * @param {HTMLElement} container
 * @param {object} spec
 * @param {string[]} spec.labels                         rótulos do eixo X
 * @param {{values: (number|null)[], colorFor: (value: number, index: number) => string, dimmed?: boolean[]}} [spec.bars]
 * @param {{values: (number|null)[], color: string}[]} [spec.lines]
 * @param {(value: number) => string} spec.axisFormat    rótulo dos ticks do eixo Y
 * @param {(index: number) => {title: string, rows: object[], note?: string}} spec.tooltip
 * @param {string} spec.ariaLabel                        descrição/narrativa do gráfico
 * @param {number} [spec.height]
 * @param {number} [spec.selectedIndex]                  mês destacado (rótulo + valor)
 * @param {(value: number) => string} [spec.valueLabel]  rótulo direto do mês destacado
 * @param {string} [spec.emptyText]
 */
export function renderColumnChart(container, spec) {
  mount(container, () => drawColumnChart(container, spec));
}

function drawColumnChart(container, spec) {
  const width = Math.floor(container.clientWidth);
  if (width === 0) return; // painel oculto: redesenha quando ficar visível
  const height = spec.height ?? 176;
  const margin = { top: 14, right: 6, bottom: 22, left: spec.leftMargin ?? 58 };
  const plotWidth = Math.max(40, width - margin.left - margin.right);
  const plotHeight = height - margin.top - margin.bottom;
  const count = spec.labels.length;

  const values = [];
  spec.bars?.values.forEach((value) => { if (value !== null && value !== undefined) values.push(value); });
  spec.lines?.forEach((line) => line.values.forEach((value) => { if (value !== null && value !== undefined) values.push(value); }));
  if (values.length === 0) {
    emptyState(container, spec.emptyText ?? 'Sem dados para o período.');
    return;
  }

  const scale = niceScale(Math.min(...values), Math.max(...values), spec.tickCount ?? 4);
  const y = (value) => margin.top + ((scale.max - value) / (scale.max - scale.min)) * plotHeight;
  const band = plotWidth / count;
  const barWidth = Math.min(24, Math.max(4, band * 0.58));
  const xCenter = (index) => margin.left + band * index + band / 2;

  const root = svg('svg', {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': spec.ariaLabel,
    tabindex: '0',
  });
  root.append(svg('title', { text: spec.ariaLabel }));

  const axes = svg('g', { 'aria-hidden': 'true' });
  for (const tick of scale.ticks) {
    const tickY = Math.round(y(tick)) + 0.5;
    axes.append(svg('line', {
      x1: margin.left, x2: width - margin.right, y1: tickY, y2: tickY,
      stroke: tick === 0 ? COLORS.axis : COLORS.grid, 'stroke-width': 1,
    }));
    axes.append(svg('text', {
      x: margin.left - 8, y: tickY, 'text-anchor': 'end', 'dominant-baseline': 'middle',
      class: 'chart-axis-label', text: spec.axisFormat(tick),
    }));
  }
  const labelStep = width < 360 ? 2 : 1;
  spec.labels.forEach((label, index) => {
    const isSelected = index === spec.selectedIndex;
    if (index % labelStep !== 0 && !isSelected) return;
    axes.append(svg('text', {
      x: xCenter(index), y: height - 6, 'text-anchor': 'middle',
      class: 'chart-axis-label', 'font-weight': isSelected ? '700' : null, fill: isSelected ? COLORS.text : null,
      text: label,
    }));
  });
  root.append(axes);

  const columns = [];
  if (spec.bars) {
    const layer = svg('g');
    spec.bars.values.forEach((value, index) => {
      const group = svg('g', { class: spec.bars.dimmed?.[index] ? 'is-dimmed' : null });
      if (value !== null && value !== undefined) {
        const path = columnPath(xCenter(index) - barWidth / 2, y(0), y(value), barWidth);
        if (path) group.append(svg('path', { d: path, fill: spec.bars.colorFor(value, index), class: 'bar' }));
      }
      layer.append(group);
      columns.push(group);
    });
    root.append(layer);
  }

  for (const line of spec.lines ?? []) {
    const segments = [];
    let current = [];
    line.values.forEach((value, index) => {
      if (value === null || value === undefined) {
        if (current.length) segments.push(current);
        current = [];
      } else {
        current.push([xCenter(index), y(value)]);
      }
    });
    if (current.length) segments.push(current);
    for (const segment of segments) {
      if (segment.length > 1) {
        root.append(svg('polyline', {
          points: segment.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(' '),
          fill: 'none', stroke: line.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
        }));
      }
      if (line.dots !== false) {
        for (const [px, py] of segment) {
          root.append(svg('circle', { cx: px, cy: py, r: 4, fill: line.color, stroke: COLORS.surface, 'stroke-width': 2 }));
        }
      }
    }
  }

  // Rótulo direto apenas no mês destacado (rotulagem seletiva).
  const selected = spec.selectedIndex;
  const selectedValue = selected !== undefined ? spec.bars?.values[selected] : null;
  if (spec.valueLabel && selectedValue !== null && selectedValue !== undefined) {
    const above = selectedValue >= 0;
    const lineValues = (spec.lines ?? []).map((line) => line.values[selected]).filter((v) => v !== null && v !== undefined);
    const highest = Math.max(selectedValue, ...lineValues);
    const labelY = above ? y(highest) - 9 : y(selectedValue) + 13;
    const anchor = selected === 0 ? 'start' : selected === count - 1 ? 'end' : 'middle';
    root.append(svg('text', {
      x: xCenter(selected), y: Math.max(10, Math.min(height - margin.bottom - 2, labelY)),
      'text-anchor': anchor, class: 'chart-value-label', 'aria-hidden': 'true', text: spec.valueLabel(selectedValue),
    }));
  }

  // Camada de interação: cada mês inteiro é o alvo (maior que a marca).
  let activeIndex = null;
  const setActive = (index, point) => {
    if (activeIndex !== null) columns[activeIndex]?.classList.remove('is-active');
    activeIndex = index;
    if (index === null) {
      hideTooltip();
      return;
    }
    columns[index]?.classList.add('is-active');
    const content = spec.tooltip(index);
    const box = root.getBoundingClientRect();
    showTooltip({ ...content, x: point?.x ?? box.left + xCenter(index), y: point?.y ?? box.top + margin.top + plotHeight / 3 });
  };

  const hits = svg('g', { 'aria-hidden': 'true' });
  for (let index = 0; index < count; index += 1) {
    const hit = svg('rect', {
      x: margin.left + band * index, y: margin.top, width: band, height: plotHeight, fill: 'transparent',
    });
    hit.addEventListener('pointermove', (event) => setActive(index, { x: event.clientX, y: event.clientY }));
    hit.addEventListener('pointerleave', () => setActive(null));
    hits.append(hit);
  }
  root.append(hits);

  root.addEventListener('keydown', (event) => {
    const keys = { ArrowRight: 1, ArrowLeft: -1 };
    if (event.key in keys) {
      event.preventDefault();
      const start = activeIndex ?? (selected ?? 0) - keys[event.key];
      setActive(Math.min(count - 1, Math.max(0, start + keys[event.key])));
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      setActive(event.key === 'Home' ? 0 : count - 1);
    } else if (event.key === 'Escape') {
      setActive(null);
    }
  });
  root.addEventListener('blur', () => setActive(null));

  clear(container);
  container.append(root);
}

/* ------------------------------------------------------------------------ */
/* Bridge horizontal (cascata): da receita ao resultado                       */
/* ------------------------------------------------------------------------ */

/**
 * @param {HTMLElement} container
 * @param {object} spec
 * @param {{id: string, label: string, kind: 'total'|'subtotal'|'delta', start: number, end: number, value: number, categoryId?: string|null}[]} spec.steps
 * @param {(value: number) => string} spec.valueFormat
 * @param {(value: number) => string} spec.axisFormat
 * @param {(step: object) => void} [spec.onSelect]  clique/Enter em uma categoria
 * @param {string} spec.ariaLabel
 */
export function renderWaterfall(container, spec) {
  mount(container, () => drawWaterfall(container, spec));
}

function truncate(text, maxChars) {
  return text.length <= maxChars ? text : `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

function drawWaterfall(container, spec) {
  const width = Math.floor(container.clientWidth);
  if (width === 0) return;
  const { steps } = spec;
  if (!steps.length || steps.every((step) => step.start === 0 && step.end === 0)) {
    emptyState(container, 'Sem lançamentos no mês para montar a cascata.');
    return;
  }

  const rowHeight = 30;
  const top = 6;
  const bottom = 26;
  const labelWidth = Math.min(220, Math.max(110, Math.floor(width * 0.3)));
  const valueSpace = width < 520 ? 74 : 104;
  const plotLeft = labelWidth + 14;
  const plotRight = width - valueSpace;
  const height = top + steps.length * rowHeight + bottom;
  const scale = niceScale(Math.min(...steps.flatMap((s) => [s.start, s.end])), Math.max(...steps.flatMap((s) => [s.start, s.end])), width < 520 ? 3 : 5);
  const x = (value) => plotLeft + ((value - scale.min) / (scale.max - scale.min)) * (plotRight - plotLeft);
  const maxChars = Math.floor(labelWidth / 6.6);

  const root = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': spec.ariaLabel });
  root.append(svg('title', { text: spec.ariaLabel }));

  const axes = svg('g', { 'aria-hidden': 'true' });
  for (const tick of scale.ticks) {
    const tickX = Math.round(x(tick)) + 0.5;
    axes.append(svg('line', {
      x1: tickX, x2: tickX, y1: top, y2: height - bottom + 4,
      stroke: tick === 0 ? COLORS.axis : COLORS.grid, 'stroke-width': 1,
    }));
    axes.append(svg('text', {
      x: tickX, y: height - 8, 'text-anchor': 'middle', class: 'chart-axis-label', text: spec.axisFormat(tick),
    }));
  }
  root.append(axes);

  steps.forEach((step, index) => {
    const centerY = top + index * rowHeight + rowHeight / 2;
    const left = x(Math.min(step.start, step.end));
    const right = x(Math.max(step.start, step.end));
    const isTotal = step.kind !== 'delta';
    const color = step.kind === 'delta'
      ? (step.value < 0 ? COLORS.negative : COLORS.positive)
      : step.kind === 'subtotal' ? COLORS.series3 : COLORS.series1;

    const row = svg('g', { class: 'waterfall-row' });
    row.append(svg('text', {
      x: labelWidth, y: centerY, 'text-anchor': 'end', 'dominant-baseline': 'middle',
      class: 'chart-axis-label', fill: isTotal ? COLORS.text : null, 'font-weight': isTotal ? '700' : null,
      text: truncate(step.label, maxChars),
    }));
    row.append(svg('rect', {
      x: left, y: centerY - 8, width: Math.max(1.5, right - left), height: 16, rx: 3, fill: color, class: 'bar',
    }));
    if (index < steps.length - 1) {
      const next = steps[index + 1];
      const joinX = Math.round(x(step.end)) + 0.5;
      if (next.start === step.end) {
        row.append(svg('line', {
          x1: joinX, x2: joinX, y1: centerY + 8, y2: centerY + rowHeight - 8, stroke: COLORS.axis, 'stroke-width': 1,
        }));
      }
    }
    row.append(svg('text', {
      x: right + 6, y: centerY, 'dominant-baseline': 'middle', 'text-anchor': 'start',
      class: 'chart-value-label', text: spec.valueFormat(step.value),
    }));

    const hit = svg('rect', { x: 0, y: centerY - rowHeight / 2, width, height: rowHeight, fill: 'transparent' });
    const tooltipContent = () => ({
      title: step.label,
      rows: [{ value: spec.valueFormat(step.value), label: isTotal ? 'Total' : 'Impacto no mês', color, kind: 'bar' }],
      note: step.categoryId ? 'Clique para ver os lançamentos.' : undefined,
    });
    hit.addEventListener('pointermove', (event) => showTooltip({ ...tooltipContent(), x: event.clientX, y: event.clientY }));
    hit.addEventListener('pointerleave', hideTooltip);
    if (step.categoryId && spec.onSelect) {
      hit.setAttribute('tabindex', '0');
      hit.setAttribute('role', 'button');
      hit.setAttribute('aria-label', `${step.label}: ${spec.valueFormat(step.value)}. Ver lançamentos`);
      hit.style.setProperty('cursor', 'pointer');
      hit.addEventListener('click', () => spec.onSelect(step));
      hit.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          spec.onSelect(step);
        }
      });
      hit.addEventListener('focus', () => {
        const box = hit.getBoundingClientRect();
        showTooltip({ ...tooltipContent(), x: box.left + right, y: box.top });
      });
      hit.addEventListener('blur', hideTooltip);
    }
    row.append(hit);
    root.append(row);
  });

  clear(container);
  container.append(root);
}
