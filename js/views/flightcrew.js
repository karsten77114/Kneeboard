import * as Briefing from './fc-briefing.js';
import * as ELB      from './fc-elb.js';
import * as Weather  from './fc-weather.js';
import * as NOTAM    from './fc-notam.js';
import { icon } from '../icons.js';

// Gate demoted from a top-level sub-tab → entry point inside Briefing.
const SUB_TABS = [
  { id: 'briefing', label: 'Briefing', icon: 'clipboard', mod: Briefing },
  { id: 'elb',      label: 'ELB',      icon: 'wrench',    mod: ELB      },
  { id: 'weather',  label: 'Weather',  icon: 'cloud',     mod: Weather  },
  { id: 'notam',    label: 'NOTAM',    icon: 'map',       mod: NOTAM    },
];

// iPad 橫向：左欄固定航班與 FMS 輸入，右欄切換頁籤
const wide = window.matchMedia('(min-width: 1000px) and (orientation: landscape)');

let activeId = 'briefing';
let activePanel = null;
let _onWide = null;

export function mount(container) {
  _render(container);
  _onWide = () => { _teardown(container); _render(container); };
  wide.addEventListener('change', _onWide);
}

export function unmount(container) {
  if (_onWide) wide.removeEventListener('change', _onWide);
  _onWide = null;
  _teardown(container);
}

function _teardown(container) {
  if (activePanel) SUB_TABS.find(t => t.id === activeId)?.mod?.unmount?.(activePanel);
  activePanel = null;
  const side = container.querySelector('#fc-side');
  if (side) Briefing.unmountSummary(side);
}

function _render(container) {
  const split = wide.matches;
  container.innerHTML = `
    <div class="${split ? 'fc-split' : ''}">
      ${split ? '<aside id="fc-side"></aside>' : ''}
      <div class="fc-main">
        <div class="sub-tabbar" id="fc-subtabs">
          ${SUB_TABS.map(t =>
            `<button class="sub-tab-btn ${t.id === activeId ? 'active' : ''}" data-tab="${t.id}">${icon(t.icon, 18)}${t.label}</button>`
          ).join('')}
        </div>
        <div id="fc-panel"></div>
      </div>
    </div>`;

  container.querySelectorAll('.sub-tab-btn').forEach(btn => {
    btn.onclick = () => _switchTab(btn.dataset.tab, container);
  });

  if (split) Briefing.mountSummary(container.querySelector('#fc-side'));
  _mountTab(activeId, container.querySelector('#fc-panel'));
}

function _switchTab(id, container) {
  if (id === activeId) return;

  const prev = SUB_TABS.find(t => t.id === activeId);
  if (prev?.mod?.unmount && activePanel) prev.mod.unmount(activePanel);

  activeId = id;
  container.querySelectorAll('.sub-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === id);
  });
  container.scrollTop = 0;   // container 就是捲動區 #main
  _mountTab(id, container.querySelector('#fc-panel'));
}

function _mountTab(id, panel) {
  panel.innerHTML = '';
  activePanel = panel;
  const tab = SUB_TABS.find(t => t.id === id);
  if (tab?.mod?.mount) tab.mod.mount(panel, { split: wide.matches });
}
