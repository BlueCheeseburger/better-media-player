'use strict';
// Injects the Liquid Glass SVG displacement filter (ported from liquid-glass-react)
// used by every .glass-warp backdrop layer. The frosted look = backdrop blur +
// this edge-displacement filter + the specular border gradients defined in CSS.
(function () {
  const maps = window.LiquidGlassMaps || {};
  const displacementMap = maps.displacementMap || '';

  function buildFilter(id, displacementScale, aberrationIntensity) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const defs = document.getElementById('glass-defs');
    const filter = document.createElementNS(svgNS, 'filter');
    filter.setAttribute('id', id);
    filter.setAttribute('x', '-35%');
    filter.setAttribute('y', '-35%');
    filter.setAttribute('width', '170%');
    filter.setAttribute('height', '170%');
    filter.setAttribute('color-interpolation-filters', 'sRGB');
    filter.innerHTML = `
      <feImage x="0" y="0" width="100%" height="100%" result="DISP" href="${displacementMap}" preserveAspectRatio="xMidYMid slice" />
      <feColorMatrix in="DISP" type="matrix" result="EDGE"
        values="0.3 0.3 0.3 0 0  0.3 0.3 0.3 0 0  0.3 0.3 0.3 0 0  0 0 0 1 0" />
      <feComponentTransfer in="EDGE" result="EDGE_MASK">
        <feFuncA type="discrete" tableValues="0 ${aberrationIntensity * 0.05} 1" />
      </feComponentTransfer>
      <feOffset in="SourceGraphic" dx="0" dy="0" result="CENTER" />
      <feDisplacementMap in="SourceGraphic" in2="DISP" scale="${displacementScale}" xChannelSelector="R" yChannelSelector="B" result="RD" />
      <feColorMatrix in="RD" type="matrix" result="RCH"
        values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" />
      <feDisplacementMap in="SourceGraphic" in2="DISP" scale="${displacementScale - aberrationIntensity * 0.05}" xChannelSelector="R" yChannelSelector="B" result="GD" />
      <feColorMatrix in="GD" type="matrix" result="GCH"
        values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" />
      <feDisplacementMap in="SourceGraphic" in2="DISP" scale="${displacementScale - aberrationIntensity * 0.1}" xChannelSelector="R" yChannelSelector="B" result="BD" />
      <feColorMatrix in="BD" type="matrix" result="BCH"
        values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" />
      <feBlend in="GCH" in2="BCH" mode="screen" result="GB" />
      <feBlend in="RCH" in2="GB" mode="screen" result="RGB" />
      <feGaussianBlur in="RGB" stdDeviation="${Math.max(0.1, 0.5 - aberrationIntensity * 0.1)}" result="ABERR" />
      <feComposite in="ABERR" in2="EDGE_MASK" operator="in" result="EDGE_ABERR" />
      <feComponentTransfer in="EDGE_MASK" result="INV"><feFuncA type="table" tableValues="1 0" /></feComponentTransfer>
      <feComposite in="CENTER" in2="INV" operator="in" result="CLEAN" />
      <feComposite in="EDGE_ABERR" in2="CLEAN" operator="over" />
    `;
    defs.appendChild(filter);
  }

  window.GlassFX = {
    init() {
      if (!displacementMap) return;
      // One shared filter is enough for all glass panels.
      buildFilter('lg-filter', 60, 2);
      document.documentElement.style.setProperty('--lg-filter', 'url(#lg-filter)');
    },
  };
})();
