import test from 'node:test';
import assert from 'node:assert/strict';

function installCanvasMocks({ width = 390, height = 180, charWidth = 7.8 } = {}) {
  const original = {
    document: globalThis.document,
    window: globalThis.window,
    ResizeObserver: globalThis.ResizeObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };

  const allCalls = [];

  const makeCtx = (calls) => {
    const ctx = {
      font: '',
      fillStyle: '',
      strokeStyle: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      lineWidth: 1,
      measureText(text) {
        return { width: String(text).length * charWidth };
      },
      setTransform() {},
      fillRect() {},
      clearRect() {},
      drawImage() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      fill() {},
      arc() {},
      setLineDash() {},
      fillText(text, x, y) {
        const call = {
          text: String(text),
          x,
          y,
          font: ctx.font,
          textAlign: ctx.textAlign,
          textBaseline: ctx.textBaseline,
        };
        calls.push(call);
        allCalls.push(call);
      },
    };
    return ctx;
  };

  const makeCanvas = (calls = []) => {
    const ctx = makeCtx(calls);
    return {
      width: 0,
      height: 0,
      clientWidth: width,
      clientHeight: height,
      style: {},
      getContext() { return ctx; },
      getBoundingClientRect() {
        return { left: 0, top: 0, width, height, right: width, bottom: height };
      },
    };
  };

  globalThis.window = { devicePixelRatio: 1 };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.requestAnimationFrame = undefined;
  globalThis.cancelAnimationFrame = undefined;
  globalThis.document = {
    createElement(tag) {
      if (tag !== 'canvas') throw new Error(`unexpected element ${tag}`);
      return makeCanvas([]);
    },
  };

  return {
    makeCanvas,
    allCalls,
    restore() {
      if (original.document === undefined) delete globalThis.document;
      else globalThis.document = original.document;
      if (original.window === undefined) delete globalThis.window;
      else globalThis.window = original.window;
      if (original.ResizeObserver === undefined) delete globalThis.ResizeObserver;
      else globalThis.ResizeObserver = original.ResizeObserver;
      if (original.requestAnimationFrame === undefined) delete globalThis.requestAnimationFrame;
      else globalThis.requestAnimationFrame = original.requestAnimationFrame;
      if (original.cancelAnimationFrame === undefined) delete globalThis.cancelAnimationFrame;
      else globalThis.cancelAnimationFrame = original.cancelAnimationFrame;
    },
  };
}

function rideSamples(distanceM) {
  const out = [];
  const steps = 120;
  for (let i = 0; i <= steps; i++) {
    const s = (i / steps) * distanceM;
    out.push({
      s,
      verticalG: 1 + 0.4 * Math.sin((i / steps) * Math.PI * 2),
      lateralG: 0.15 * Math.cos((i / steps) * Math.PI * 2),
    });
  }
  return out;
}

function labelBounds(call, charWidth) {
  const w = String(call.text).length * charWidth;
  if (call.textAlign === 'center') return { left: call.x - w / 2, right: call.x + w / 2 };
  if (call.textAlign === 'right') return { left: call.x - w, right: call.x };
  return { left: call.x, right: call.x + w };
}

test('distance labels stay within the chart bounds on a 155 m mobile-width ride', async () => {
  const charWidth = 7.8;
  const width = 390;
  const mocks = installCanvasMocks({ width, height: 180, charWidth });
  try {
    const { createChart } = await import('../src/chart.js?chart-regression-mobile-155-v2');
    const calls = [];
    const canvas = mocks.makeCanvas(calls);
    const chart = createChart(canvas);
    // 158m reaches a 160m tick near the right edge (the 155m reported case class).
    chart.draw(rideSamples(158), 0);

    const distanceLabels = mocks.allCalls.filter((c) => /^\d+(?:\.\d+)? m$/.test(c.text));
    assert.ok(distanceLabels.length >= 3, `expected distance labels, got ${distanceLabels.length}; labels=${JSON.stringify(mocks.allCalls.map(c=>c.text))}`);

    for (const call of distanceLabels) {
      const { left, right } = labelBounds(call, charWidth);
      assert.ok(left >= -1, `label "${call.text}" overflowed left edge: ${left}`);
      assert.ok(right <= width + 1, `label "${call.text}" overflowed right edge: ${right} (canvas ${width})`);
    }
  } finally {
    mocks.restore();
  }
});

test('distance labels remain readable and in-bounds on a narrow 320px chart', async () => {
  const charWidth = 7.2;
  const width = 320;
  const mocks = installCanvasMocks({ width, height: 170, charWidth });
  try {
    const { createChart } = await import('../src/chart.js?chart-regression-narrow-320-v2');
    const calls = [];
    const canvas = mocks.makeCanvas(calls);
    const chart = createChart(canvas);
    chart.draw(rideSamples(158), 0);

    const distanceLabels = mocks.allCalls.filter((c) => /^\d+(?:\.\d+)? m$/.test(c.text));
    assert.ok(distanceLabels.length >= 2, `expected distance labels, got ${distanceLabels.length}; labels=${JSON.stringify(mocks.allCalls.map(c=>c.text))}`);

    const centers = distanceLabels.map((c) => c.x).sort((a, b) => a - b);
    for (let i = 1; i < centers.length; i++) {
      assert.ok(centers[i] - centers[i - 1] >= 16, `distance labels too crowded: gaps ${centers}`);
    }
    for (const call of distanceLabels) {
      const { left, right } = labelBounds(call, charWidth);
      assert.ok(left >= -1, `label "${call.text}" overflowed left edge: ${left}`);
      assert.ok(right <= width + 1, `label "${call.text}" overflowed right edge: ${right} (canvas ${width})`);
    }
  } finally {
    mocks.restore();
  }
});
