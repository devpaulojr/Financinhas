/**
 * Financinhas — dom.js
 * ---------------------------------------------------------------------------
 * Construção SEGURA de DOM. Todo conteúdo dinâmico entra como texto
 * (textContent / createTextNode); nenhuma string vira HTML. Isso, somado à CSP
 * com Trusted Types, elimina a classe de XSS por injeção de marcação.
 *
 * Bloqueios aplicados por este módulo:
 *  - atributos de evento inline (on*) — use a chave `on` com addEventListener;
 *  - atributo `style` (bloqueado pela CSP) — use a chave `style` (CSSOM);
 *  - URLs com esquema perigoso (javascript:, data:, vbscript:...) em href/src.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
export const ICON_SPRITE_URL = '/assets/img/icons.svg';

const URL_ATTRIBUTES = new Set(['href', 'src', 'action', 'formaction', 'poster', 'xlink:href']);
const SAFE_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);

/**
 * Valida uma URL para uso em href/src.
 * Permite: caminhos relativos à origem ("/x", "#id", "?q"), http(s), mailto e,
 * quando `allowBlob`, blob: da própria origem (pré-visualização de upload).
 * @returns {string | null} a URL segura ou null quando bloqueada
 */
export function safeUrl(value, { allowBlob = true } = {}) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.startsWith('#') || trimmed.startsWith('?')) return trimmed;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\')) return trimmed;
  let parsed;
  try {
    parsed = new URL(trimmed, typeof location !== 'undefined' ? location.origin : 'http://localhost');
  } catch {
    return null;
  }
  if (SAFE_PROTOCOLS.has(parsed.protocol)) return parsed.href;
  if (allowBlob && parsed.protocol === 'blob:' && typeof location !== 'undefined' && trimmed.startsWith(`blob:${location.origin}/`)) {
    return trimmed;
  }
  return null;
}

function setAttributeSafely(node, name, value) {
  const lower = name.toLowerCase();
  if (lower.startsWith('on')) {
    throw new Error(`Atributo de evento inline bloqueado: ${name}. Use { on: { evento: fn } }.`);
  }
  if (lower === 'style' || lower === 'srcdoc') {
    throw new Error(`Atributo bloqueado pela política de segurança: ${name}.`);
  }
  if (URL_ATTRIBUTES.has(lower)) {
    const safe = safeUrl(String(value));
    if (!safe) {
      console.warn(`[dom] URL bloqueada no atributo ${name}.`);
      return;
    }
    node.setAttribute(name, safe);
    return;
  }
  node.setAttribute(name, value === true ? '' : String(value));
}

function applyProps(node, props) {
  if (!props) return;
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    switch (key) {
      case 'class':
      case 'className': {
        const classes = Array.isArray(value) ? value.filter(Boolean).join(' ') : String(value);
        if (classes) node.setAttribute('class', classes);
        break;
      }
      case 'text':
        node.textContent = String(value);
        break;
      case 'dataset':
        for (const [dataKey, dataValue] of Object.entries(value)) {
          if (dataValue !== undefined && dataValue !== null) node.dataset[dataKey] = String(dataValue);
        }
        break;
      case 'style':
        // CSSOM não é afetado pela diretiva style-src da CSP.
        for (const [property, propertyValue] of Object.entries(value)) {
          if (propertyValue !== undefined && propertyValue !== null) node.style.setProperty(property, String(propertyValue));
        }
        break;
      case 'on':
        for (const [eventName, handler] of Object.entries(value)) node.addEventListener(eventName, handler);
        break;
      case 'attrs':
        for (const [attrName, attrValue] of Object.entries(value)) {
          if (attrValue !== undefined && attrValue !== null && attrValue !== false) setAttributeSafely(node, attrName, attrValue);
        }
        break;
      case 'value':
      case 'checked':
      case 'selected':
      case 'disabled':
      case 'hidden':
        node[key] = value;
        break;
      default:
        setAttributeSafely(node, key, value);
    }
  }
}

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) {
      appendChildren(node, child);
    } else if (child instanceof Node) {
      node.append(child);
    } else {
      node.append(document.createTextNode(String(child)));
    }
  }
}

/**
 * Cria um elemento HTML.
 * el('button', { class: 'btn', type: 'button', on: { click } }, 'Salvar')
 */
export function el(tag, props, ...children) {
  const node = document.createElement(tag);
  applyProps(node, props);
  appendChildren(node, children);
  return node;
}

/** Cria um elemento SVG (namespace correto). */
export function svg(tag, props, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  applyProps(node, props);
  appendChildren(node, children);
  return node;
}

/**
 * Ícone do sprite SVG externo (sem Base64, cacheável).
 * @param {string} name nome do símbolo sem o prefixo "i-"
 * @param {{className?: string, title?: string}} [options] `title` torna o ícone anunciável
 */
export function icon(name, { className, title } = {}) {
  const node = svg('svg', {
    class: ['icon', className],
    focusable: 'false',
    'aria-hidden': title ? undefined : 'true',
    role: title ? 'img' : undefined,
  });
  if (title) node.append(svg('title', { text: title }));
  node.append(svg('use', { href: `${ICON_SPRITE_URL}#i-${name}` }));
  return node;
}

/** Remove todos os filhos de um nó. */
export function clear(node) {
  node.replaceChildren();
  return node;
}

export function qs(selector, root = document) {
  return root.querySelector(selector);
}

export function qsa(selector, root = document) {
  return Array.from(root.querySelectorAll(selector));
}

/** Gera um id único para associações ARIA (aria-describedby, aria-controls...). */
let idCounter = 0;
export function uid(prefix = 'fx') {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}
