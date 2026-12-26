// 按结构描述生成参数面板。
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v);
  }
  for (const k of kids) e.append(k);
  return e;
}
export { el };

const fmt = (v, step) => (step < 0.1 ? v.toFixed(2) : step < 1 ? v.toFixed(1) : String(Math.round(v)));

export function buildPanel(root, schema, getState, onChange, getDefault) {
  const rows = [];
  root.textContent = '';
  for (const group of schema) {
    const d = el('details', { class: 'group' }, el('summary', { text: group.title }));
    if (group.open) d.open = true;
    for (const it of group.items) {
      let wrap, input, out;
      if (it.type === 'range') {
        input = el('input', { type: 'range', min: it.min, max: it.max, step: it.step, 'aria-label': it.label });
        out = el('output');
        wrap = el('div', { class: 'field' }, el('div', { class: 'field-head' }, el('span', { text: it.label }), out), input);
        if (it.hint) wrap.append(el('small', { text: it.hint }));
        if (getDefault) {
          out.title = '双击恢复默认值'; out.style.cursor = 'pointer';
          out.addEventListener('dblclick', () => { getState()[it.k] = getDefault()[it.k]; refresh(); onChange(it.k, true); });
        }
        input.addEventListener('input', () => { const s = getState(); s[it.k] = parseFloat(input.value); out.textContent = `${fmt(s[it.k], it.step)} ${it.unit}`; onChange(it.k, false); });
        input.addEventListener('change', () => onChange(it.k, true));
      } else if (it.type === 'toggle') {
        input = el('input', { type: 'checkbox' });
        wrap = el('label', { class: 'switch' }, input, el('span', { text: it.label }));
        input.addEventListener('change', () => { getState()[it.k] = input.checked; onChange(it.k, true); refresh(); });
      } else if (it.type === 'select') {
        input = el('select', { 'aria-label': it.label });
        for (const [v, name] of it.options) input.append(el('option', { value: v, text: name }));
        wrap = el('div', { class: 'field' }, el('div', { class: 'field-head' }, el('span', { text: it.label })), input);
        input.addEventListener('change', () => {
          const s = getState();
          if (it.preset) it.preset(s, input.value); else s[it.k] = input.value;
          onChange(it.k, true); refresh();
        });
      }
      d.append(wrap);
      rows.push({ it, wrap, input, out });
    }
    root.append(d);
  }
  function refresh() {
    const s = getState();
    for (const r of rows) {
      r.wrap.hidden = r.it.show ? !r.it.show(s) : false;
      if (r.it.type === 'range') { r.input.value = s[r.it.k]; r.out.textContent = `${fmt(+s[r.it.k], r.it.step)} ${r.it.unit}`; }
      else if (r.it.type === 'toggle') r.input.checked = !!s[r.it.k];
      else r.input.value = s[r.it.k];
    }
  }
  refresh();
  return { refresh };
}
