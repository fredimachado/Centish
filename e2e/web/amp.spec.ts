import { expect, test, type Locator, type Page } from '@playwright/test';
import { readSnapshot, record } from '@soundor/core/state';

// Exact names throughout: Lead, Lead Drive, Lead Master and Master share words.
const sliders = [
  'Input', 'Gate', 'Volume', 'Treble', 'Bass', 'Middle', 'Lead Drive', 'Lead Master', 'Master', 'Output',
  'EQ 80', 'EQ 240', 'EQ 750', 'EQ 2200', 'EQ 6600', 'Spread',
];
const buttons = ['Reset', 'Bypass', 'Cab', 'Double', 'Lead', 'Rhythm Bright', 'Lead Bright', 'Lead Fat',
  'Previous preset', 'Next preset', 'Save preset', 'Copy A to B', 'Undo', 'Redo'];
const choices = { EQ: ['In', 'Out', 'Auto'], Oversampling: ['4x', '8x', '16x'] };

const retainedSvgAttributes = (rows: string[][]) => rows.map(row => row.map(value => Number.isFinite(Number(value)) ? String(Math.fround(Number(value))) : value));

test('the built web selector renders the approved artwork above both labels', async ({ page }) => {
  await page.goto('./?embed');
  const group = page.getByRole('radiogroup', { name: 'Lower panel', exact: true });
  await expect(group.getByRole('radio')).toHaveCount(2);
  for (const selected of ['Amp', 'Input']) {
    await group.getByRole('radio', { name: selected, exact: true }).click();
    for (const name of ['Amp', 'Input']) {
      const radio = group.getByRole('radio', { name, exact: true });
      const viewport = radio.locator('svg[viewBox="0 0 24 24"]');
      await expect(viewport).toHaveCount(1);
      const art = viewport.locator(':scope > g');
      await expect(art).toHaveAttribute('color', name === selected ? '#f0f2ea' : '#485047');
      await expect(art).toHaveAttribute('fill', 'none'); await expect(art).toHaveAttribute('stroke', 'currentColor');
      await expect(art).toHaveAttribute('stroke-width', '1.5');
      await expect(art).toHaveAttribute('stroke-linecap', 'round'); await expect(art).toHaveAttribute('stroke-linejoin', 'round');
      const drawing = await radio.locator('svg').first().boundingBox(), caption = await radio.getByText(name, { exact: true }).boundingBox();
      if (!drawing || !caption) throw new Error('Missing selector layout');
      expect(drawing.y + drawing.height).toBeLessThan(caption.y);
      expect(drawing.width).toBeCloseTo(20, 1); expect(drawing.height).toBeCloseTo(20, 1);
      expect(Math.abs(drawing.x + drawing.width / 2 - caption.x - caption.width / 2)).toBeLessThan(1);
      const tags = await art.evaluate(element => Array.from(element.children, child => child.tagName));
      if (name === 'Amp') {
        expect(tags).toEqual(['path', 'rect', 'path', 'rect', 'path', 'rect', 'path', 'rect', 'path', 'rect']);
        expect(await art.locator(':scope > path').evaluateAll(elements => elements.map(element => [element.getAttribute('d'), element.getAttribute('stroke-width')]))).toEqual(retainedSvgAttributes([
          ['M3 2V22', '1.4'], ['M7.5 2V22', '1.4'], ['M12 2V22', '1.4'], ['M16.5 2V22', '1.4'], ['M21 2V22', '1.4'],
        ]));
        expect(await art.locator('rect').evaluateAll(elements => elements.map(element => ['x', 'y', 'width', 'height', 'rx', 'fill', 'stroke'].map(attribute => element.getAttribute(attribute))))).toEqual(retainedSvgAttributes([
          ['1.3', '3.3', '3.4', '2.6', '0.8', 'currentColor', 'none'], ['5.8', '11.1', '3.4', '2.6', '0.8', 'currentColor', 'none'],
          ['10.3', '17.1', '3.4', '2.6', '0.8', 'currentColor', 'none'], ['14.8', '15.1', '3.4', '2.6', '0.8', 'currentColor', 'none'],
          ['19.3', '5.1', '3.4', '2.6', '0.8', 'currentColor', 'none'],
        ]));
      } else {
        expect(tags).toEqual(['g', 'path']);
        const plug = art.locator(':scope > g');
        expect(await plug.locator(':scope > path').evaluateAll(elements => elements.map(element => element.getAttribute('d')))).toEqual([
          'M-1.2 -7.6V-8.4L0 -9.6L1.2 -8.4V-7.6Z', 'M-0.75 -6.8V-1.8M0.75 -6.8V-1.8',
          'M-1.9 -1.8H1.9V4.4L1 5.8H-1L-1.9 4.4Z', 'M-1.9 0.1H1.9',
        ]);
        await expect(plug.locator('rect')).toHaveAttribute('fill', 'currentColor');
        await expect(plug.locator('rect')).toHaveAttribute('stroke', 'none');
        await expect(art.locator(':scope > path')).toHaveAttribute('d', 'M7.4 13.6L5.2 15.8a3.2 3.2 0 0 0 4.52 4.52L16.8 13.2a2.4 2.4 0 0 1 3.4 3.4L14.6 22.2');
        const matrix = await plug.evaluate(element => {
          if (!(element instanceof SVGGraphicsElement)) throw new Error('Missing SVG group');
          const matrix = element.transform.baseVal.consolidate()?.matrix; if (!matrix) throw new Error('Missing transform');
          return [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f];
        });
        [Math.SQRT1_2, Math.SQRT1_2, -Math.SQRT1_2, Math.SQRT1_2, 11.5, 9.5].forEach((value, index) => expect(matrix[index]).toBeCloseTo(value, 6));
      }
    }
  }
  await page.getByRole('slider', { name: 'Output', exact: true }).focus(); await page.keyboard.press('Tab');
  await expect(group.getByRole('radio', { name: 'Input', exact: true })).toBeFocused();
  await page.keyboard.press('Home'); await expect(group.getByRole('radio', { name: 'Amp', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowLeft'); await expect(group.getByRole('radio', { name: 'Input', exact: true })).toBeFocused();
  await page.keyboard.press('Tab'); await expect(page.getByRole('radio', { name: 'L', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight'); await expect(page.getByRole('radio', { name: 'R', exact: true })).toBeFocused();
  for (const name of ['Amp', 'Input']) {
    const box = await group.getByRole('radio', { name, exact: true }).locator('svg').first().boundingBox(); if (!box) throw new Error('Missing icon');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(group.getByRole('radio', { name, exact: true })).toBeChecked();
  }
  await expect(page.getByRole('radio', { name: 'R', exact: true })).toBeChecked();
});

test('marker wheel remains usable at supported sizes', async ({ page }) => {
  test.setTimeout(120_000);
  for (const [width, height] of [[900, 576], [1200, 768], [3600, 2304]] as const) {
    await page.setViewportSize({ width, height }); await page.goto('./?embed');
    await page.getByRole('radio', { name: 'Input', exact: true }).click();
    for (const side of ['L', 'R']) for (const double of [false, true]) {
      await page.getByRole('radio', { name: side, exact: true }).click();
      const toggle = page.getByRole('button', { name: 'Double', exact: true });
      if ((await toggle.getAttribute('aria-pressed')) !== String(double)) await toggle.click();
      const suffix = side === 'L' ? '' : ' R';
      const q = page.getByRole('slider', { name: `EQ Q${suffix}`, exact: true });
      const marker = page.getByRole('slider', { name: `Input EQ band${suffix}`, exact: true });
      const before = await q.getAttribute('aria-valuenow');
      const minimum = Number(await q.getAttribute('aria-valuemin')), maximum = Number(await q.getAttribute('aria-valuemax'));
      const expected = Number(before) * (maximum / minimum) ** 0.009;
      const frequency = await page.getByRole('slider', { name: `EQ Frequency${suffix}`, exact: true }).getAttribute('aria-valuenow');
      const gain = await page.getByRole('slider', { name: `EQ Gain${suffix}`, exact: true }).getAttribute('aria-valuenow');
      // Keep queries outside the burst; exact gesture timing belongs to the fake-timer tests.
      await marker.hover(); await page.mouse.wheel(0, -10);
      await page.keyboard.down('Shift'); await page.mouse.wheel(0, 1000); await page.keyboard.up('Shift');
      await expect.poll(async () => Number(await q.getAttribute('aria-valuenow'))).toBeCloseTo(expected, 5);
      const final = await q.getAttribute('aria-valuenow');
      console.log('browser marker wheel', { width, height, side, double, eq: 'off', before, final });
      await expect(page.getByRole('slider', { name: `EQ Frequency${suffix}`, exact: true })).toHaveAttribute('aria-valuenow', frequency!);
      await expect(page.getByRole('slider', { name: `EQ Gain${suffix}`, exact: true })).toHaveAttribute('aria-valuenow', gain!);
      await expect(page.getByRole('button', { name: `Input EQ${suffix}`, exact: true })).toHaveAttribute('aria-pressed', 'false');
      await page.getByRole('button', { name: 'Undo', exact: true }).hover();
      await expect(page.getByText(`Undo: Change EQ Q${suffix}`, { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await expect(q).toHaveAttribute('aria-valuenow', before!);
      await page.getByRole('button', { name: 'Redo', exact: true }).click();
      await expect(q).toHaveAttribute('aria-valuenow', final!);
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      const plot = page.getByRole('img', { name: `Input EQ response${suffix}`, exact: true });
      const bounds = await plot.boundingBox(); if (!bounds) throw new Error('Missing plot bounds');
      await page.mouse.move(bounds.x + 20, bounds.y + 20); await page.mouse.wheel(0, -10);
      await expect(q).toHaveAttribute('aria-valuenow', before!);
    }
  }
});

test('wheel outside the selected marker leaves Q alone', async ({ page }) => {
  for (const [width, height] of [[900, 576], [1200, 768], [3600, 2304]] as const) {
    await page.setViewportSize({ width, height }); await page.goto('./?embed');
    await page.getByRole('radio', { name: 'Input', exact: true }).click();
    await page.getByRole('radio', { name: 'R', exact: true }).click();
    await page.getByRole('button', { name: 'Input EQ R', exact: true }).click();
    const marker = page.getByRole('slider', { name: 'Input EQ band R', exact: true });
    for (let index = 0; index < 20; index++) await marker.press('ArrowUp');
    const faintPoint = await marker.boundingBox(); if (!faintPoint) throw new Error('Missing reference position');
    const rightQ = await page.getByRole('slider', { name: 'EQ Q R', exact: true }).getAttribute('aria-valuenow');
    await page.getByRole('radio', { name: 'L', exact: true }).click();
    const q = page.getByRole('slider', { name: 'EQ Q', exact: true });
    const leftQ = await q.getAttribute('aria-valuenow');
    await page.mouse.move(faintPoint.x + faintPoint.width / 2, faintPoint.y + faintPoint.height / 2);
    await page.mouse.wheel(0, -10);
    await expect(q).toHaveAttribute('aria-valuenow', leftQ!);
    await page.getByRole('radio', { name: 'R', exact: true }).click();
    await expect(page.getByRole('slider', { name: 'EQ Q R', exact: true })).toHaveAttribute('aria-valuenow', rightQ!);
    await page.getByRole('radio', { name: 'L', exact: true }).click();
    await expect(q).toHaveAttribute('aria-valuenow', leftQ!);
  }
});

test('the response layers remain legible at supported sizes', async ({ page }) => {
  test.setTimeout(120_000);
  for (const [width, height] of [[900, 576], [1200, 768], [3600, 2304]] as const) {
    await page.setViewportSize({ width, height }); await page.goto('./?embed');
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await page.getByRole('radio', { name: 'Input', exact: true }).click();
    await page.getByRole('button', { name: 'Input EQ', exact: true }).click();
    const left = page.getByRole('slider', { name: 'Input EQ band', exact: true });
    for (let index = 0; index < 20; index++) await left.press('ArrowUp');
    await page.getByRole('radio', { name: 'R', exact: true }).click();
    await page.getByRole('button', { name: 'Input EQ R', exact: true }).click();
    const right = page.getByRole('slider', { name: 'Input EQ band R', exact: true });
    for (let index = 0; index < 20; index++) await right.press('ArrowDown');
    for (const side of ['L', 'R']) for (const double of [false, true]) {
      await page.getByRole('radio', { name: side, exact: true }).click();
      const toggle = page.getByRole('button', { name: 'Double', exact: true });
      if ((await toggle.getAttribute('aria-pressed')) !== String(double)) await toggle.click();
      const suffix = side === 'L' ? '' : ' R';
      const plot = page.getByRole('img', { name: `Input EQ response${suffix}`, exact: true });
      const marker = page.getByRole('slider', { name: `Input EQ band${suffix}`, exact: true });
      const markerBounds = await marker.boundingBox(); if (!markerBounds) throw new Error('Missing marker bounds');
      const painted = await plot.evaluate((element, markerBounds) => {
        const canvas = element instanceof HTMLCanvasElement ? element : element.querySelector('canvas');
        if (!canvas) throw new Error('Missing plot canvas');
        const context = canvas.getContext('2d'); if (!context) throw new Error('Missing plot context');
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        const bounds = canvas.getBoundingClientRect();
        const markerLeft = (markerBounds.x - bounds.x) / bounds.width;
        const markerRight = (markerBounds.x + markerBounds.width - bounds.x) / bounds.width;
        const regions = [[0.25, 0.4], [0.45, 0.55], [0.8, 0.95]] as const;
        let faint = 0;
        const foreground = [0, 0, 0];
        for (let index = 0; index < pixels.length; index += 4) {
          if (Math.abs(pixels[index]! - 72) < 5 && Math.abs(pixels[index + 1]! - 80) < 5
            && Math.abs(pixels[index + 2]! - 71) < 5 && pixels[index + 3]! > 20 && pixels[index + 3]! <= 70) faint++;
          if (pixels[index + 3]! > 100 && (
            (pixels[index + 1]! > pixels[index]! + 10 && pixels[index + 1]! > pixels[index + 2]! + 20)
            // The muted foreground blends with the reference and grid near coincident sections.
            || (pixels[index]! > 80 && pixels[index]! < 140
              && Math.abs(pixels[index]! - pixels[index + 1]!) < 5 && pixels[index + 2]! > pixels[index + 1]! + 6))) {
            const x = (index / 4 % canvas.width) / canvas.width;
            const y = Math.floor(index / 4 / canvas.width) / canvas.height;
            if (y < 0.08 || y > 0.85 || (x >= markerLeft && x <= markerRight)) continue;
            for (const [region, [left, right]] of regions.entries()) {
              if (x >= left && x < right) foreground[region] = foreground[region]! + 1;
            }
          }
        }
        return { faint, foreground };
      }, markerBounds);
      expect(painted.faint).toBeGreaterThan(20);
      for (const [region, count] of painted.foreground.entries()) {
        expect(count, `${width}x${height} ${side} Double ${double}: foreground region ${region} away from marker`).toBeGreaterThan(5);
      }
      await expect(page.getByRole('slider', { name: /Input EQ band/ })).toHaveCount(1);
      await marker.focus(); await expect(marker).toBeFocused(); await marker.press('ArrowRight');
      await expect(plot).toBeInViewport();
    }
    await page.getByRole('button', { name: 'Copy R to L', exact: true }).click();
    await expect(page.getByRole('slider', { name: /Input EQ band/ })).toHaveCount(1);
    await page.getByRole('slider', { name: 'Input EQ band R', exact: true }).press('ArrowUp');
  }
});

test('a browser preset reload retains both Input sets', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('./');
  await page.getByRole('radio', { name: 'Input', exact: true }).click();
  await page.getByRole('slider', { name: 'Boost Level', exact: true }).focus();
  await page.keyboard.press('ArrowUp');
  const left = await page.getByRole('slider', { name: 'Boost Level', exact: true }).getAttribute('aria-valuetext');
  await page.getByRole('combobox', { name: 'Boost Type', exact: true }).click();
  await page.getByRole('menuitem', { name: 'T808', exact: true }).click();
  await page.getByRole('button', { name: 'Input EQ', exact: true }).click();
  await page.getByRole('radio', { name: 'Low Shelf', exact: true }).click();
  const leftMarker = page.getByRole('slider', { name: 'Input EQ band', exact: true });
  for (let index = 0; index < 20; index++) await leftMarker.press('ArrowUp');
  const leftGain = await page.getByRole('slider', { name: 'EQ Gain', exact: true }).getAttribute('aria-valuetext');
  await page.getByRole('radio', { name: 'R', exact: true }).click();
  await page.getByRole('slider', { name: 'Boost Level R', exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  const right = await page.getByRole('slider', { name: 'Boost Level R', exact: true }).getAttribute('aria-valuetext');
  await page.getByRole('combobox', { name: 'Boost Type R', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Treble Boost', exact: true }).click();
  await page.getByRole('button', { name: 'Input EQ R', exact: true }).click();
  await page.getByRole('radio', { name: 'High Shelf', exact: true }).click();
  const rightMarker = page.getByRole('slider', { name: 'Input EQ band R', exact: true });
  for (let index = 0; index < 15; index++) await rightMarker.press('ArrowDown');
  const rightGain = await page.getByRole('slider', { name: 'EQ Gain R', exact: true }).getAttribute('aria-valuetext');
  await expect(page.getByRole('img', { name: 'Input EQ response R', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(async () => Number(await page.getByRole('progressbar', { name: 'Output peak', exact: true }).getAttribute('aria-valuenow')), { timeout: 20_000 }).toBeGreaterThan(-40);
  await page.getByRole('button', { name: 'Double', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'R', exact: true })).toHaveAttribute('aria-checked', 'true');
  const saved = await saveWebPreset(page, 'Two Input sets');
  expect(saved.document.parameters.boostLevel).not.toBe(saved.document.parameters.rightBoostLevel);
  await page.reload();
  await page.getByRole('radio', { name: 'Input', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'L', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Next preset', exact: true }).click();
  await page.getByRole('radio', { name: 'R', exact: true }).click();
  await page.getByRole('button', { name: /^Preset menu: / }).click();
  await page.getByRole('menuitem', { name: 'Two Input sets', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'R', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('slider', { name: 'Boost Level R', exact: true })).toHaveAttribute('aria-valuetext', right!);
  await expect(page.getByRole('slider', { name: 'EQ Gain R', exact: true })).toHaveAttribute('aria-valuetext', rightGain!);
  await expect(page.getByRole('radio', { name: 'High Shelf', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Copy L to R', exact: true }).click();
  await expect(page.getByRole('slider', { name: 'EQ Gain R', exact: true })).toHaveAttribute('aria-valuetext', leftGain!);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('slider', { name: 'EQ Gain R', exact: true })).toHaveAttribute('aria-valuetext', rightGain!);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.getByRole('slider', { name: 'EQ Gain R', exact: true })).toHaveAttribute('aria-valuetext', leftGain!);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByRole('radio', { name: 'L', exact: true }).click();
  await expect(page.getByRole('slider', { name: 'Boost Level', exact: true })).toHaveAttribute('aria-valuetext', left!);
  await expect(page.getByRole('slider', { name: 'EQ Gain', exact: true })).toHaveAttribute('aria-valuetext', leftGain!);
  await page.getByRole('button', { name: 'Copy R to L', exact: true }).click();
  await expect(page.getByRole('slider', { name: 'Boost Level', exact: true })).toHaveAttribute('aria-valuetext', right!);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('slider', { name: 'Boost Level', exact: true })).toHaveAttribute('aria-valuetext', left!);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.getByRole('slider', { name: 'Boost Level', exact: true })).toHaveAttribute('aria-valuetext', right!);
});

test('the scaled editor fits both pages and keeps pointer and keyboard editing aligned', async ({ page }) => {
  test.setTimeout(120_000);
  let previousFrequency: number | undefined;
  let previousGain: number | undefined;
  for (const [width, height] of [[900, 576], [1200, 768], [3600, 2304]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('./?embed');
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    const editor = page.locator('.soundor-viewport');
    await expect(editor).toBeVisible();
    const frame = await editor.boundingBox();
    expect(frame).toMatchObject({ width, height });
    for (const name of ['Amp', 'Input']) {
      await page.getByRole('radio', { name, exact: true }).click();
      const boxes = await editor.locator('[role="slider"], [role="button"], [role="radio"], [role="combobox"], [role="img"], [role="meter"]').evaluateAll(elements =>
        elements.filter(element => element.getBoundingClientRect().width > 0).map(element => {
          const rect = element.getBoundingClientRect();
          return { name: element.getAttribute('aria-label') ?? element.textContent, x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom };
        }));
      expect(boxes.length).toBeGreaterThan(20);
      for (const box of boxes) {
        expect(box.x, box.name ?? '').toBeGreaterThanOrEqual(0);
        expect(box.y, box.name ?? '').toBeGreaterThanOrEqual(0);
        expect(box.right, box.name ?? '').toBeLessThanOrEqual(width + 1);
        expect(box.bottom, box.name ?? '').toBeLessThanOrEqual(height + 1);
      }
      const clipped = await editor.locator('.sd-text').evaluateAll((elements, scale) => elements.flatMap(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const text = range.getBoundingClientRect();
        if (!text.width || !text.height) return [];
        for (let parent: Element | null = element; parent; parent = parent.parentElement) {
          const style = getComputedStyle(parent);
          const rect = parent.getBoundingClientRect();
          if ((['hidden', 'clip'].includes(style.overflowX) && (text.left < rect.left - scale || text.right > rect.right + scale))
            || (['hidden', 'clip'].includes(style.overflowY) && (text.top < rect.top - scale || text.bottom > rect.bottom + scale))) {
            return [element.textContent];
          }
        }
        return [];
      }), width / 1200);
      expect(clipped).toEqual([]);
    }
    const plot = page.getByRole('img', { name: 'Input EQ response', exact: true });
    const graph = await plot.boundingBox();
    expect(graph?.width).toBeCloseTo(328 * width / 1200, 0);
    const marker = page.getByRole('slider', { name: 'Input EQ band', exact: true });
    await marker.focus();
    await expect(marker).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(page.getByRole('slider', { name: 'EQ Gain', exact: true })).toHaveAttribute('aria-valuetext', '0.3 dB');
    const handle = await marker.boundingBox();
    if (!graph || !handle) throw new Error('Missing graph or marker bounds');
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + graph.width * 0.08, y - graph.height * 0.08, { steps: 5 });
    await page.mouse.up();
    const frequency = Number(await page.getByRole('slider', { name: 'EQ Frequency', exact: true }).getAttribute('aria-valuenow'));
    const gain = Number(await page.getByRole('slider', { name: 'EQ Gain', exact: true }).getAttribute('aria-valuenow'));
    expect(frequency).toBeGreaterThan(1200);
    expect(gain).toBeGreaterThan(1);
    if (previousFrequency !== undefined && previousGain !== undefined) {
      expect(frequency / previousFrequency).toBeCloseTo(1, 1);
      expect(gain / previousGain).toBeCloseTo(1, 1);
    }
    previousFrequency = frequency;
    previousGain = gain;
    await page.getByRole('combobox', { name: 'Boost Type', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: 'Treble Boost', exact: true })).toBeInViewport();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Preset menu: / }).click();
    await expect(page.getByRole('menuitem', { name: 'Singing Lead', exact: true })).toBeInViewport();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Save preset', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Save preset', exact: true })).toBeInViewport();
    await page.keyboard.press('Escape');
  }
});

/** What every slider shows and which option of each choice is selected. */
async function panel(page: Page) {
  const shown: Record<string, string | null> = {};
  for (const name of sliders) {
    shown[name] = await page.getByRole('slider', { name, exact: true }).getAttribute('aria-valuetext');
  }
  for (const [group, options] of Object.entries(choices)) {
    const radios = page.getByRole('radiogroup', { name: group, exact: true });
    for (const name of options) {
      shown[`${group} ${name}`] = await radios.getByRole('radio', { name, exact: true }).getAttribute('aria-checked');
    }
  }
  return shown;
}

test('the Centish tab icon loads under the site base path', async ({ page }) => {
  await page.goto('./');
  const icon = page.locator('link[rel="icon"]');
  await expect(icon).toHaveAttribute('type', 'image/svg+xml');
  const size = await icon.evaluate(async (link: HTMLLinkElement) => {
    const image = new Image();
    image.src = link.href;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  });
  expect(size).toEqual([128, 128]);
});

test('the amp loads with its matched settings', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('./');

  for (const name of sliders) {
    await expect(page.getByRole('slider', { name, exact: true })).toHaveAttribute('aria-valuetext', /\d/);
  }
  for (const name of buttons) {
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  }
  for (const [group, options] of Object.entries(choices)) {
    const radios = page.getByRole('radiogroup', { name: group, exact: true });
    for (const name of options) await expect(radios.getByRole('radio', { name, exact: true })).toBeVisible();
  }
  // Loaded is matched: Reset, which recalls every default, changes nothing.
  const loaded = await panel(page);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  expect(await panel(page)).toEqual(loaded);
  expect(errors).toEqual([]);
});

test('a knob answers the keyboard, and Reset restores the matched sound', async ({ page }) => {
  await page.goto('./');
  const drive = page.getByRole('slider', { name: 'Lead Drive', exact: true });
  const matched = (await drive.getAttribute('aria-valuetext'))!;
  await drive.focus();
  await page.keyboard.press('ArrowUp');
  await expect(drive).not.toHaveAttribute('aria-valuetext', matched);
  await page.getByRole('radio', { name: '16x', exact: true }).click();
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(drive).toHaveAttribute('aria-valuetext', matched);
  await expect(page.getByRole('radio', { name: '16x', exact: true })).not.toHaveAttribute('aria-checked', 'true');
});

test('Gate responds to keyboard and reset in the browser', async ({ page }) => {
  await page.goto('./');
  const gate = page.getByRole('slider', { name: 'Gate', exact: true });
  await expect(gate).toHaveAttribute('aria-valuetext', '-40.0 dB');
  await expect(page.getByRole('img', { name: 'Gate closed', exact: true })).toBeVisible();

  await gate.focus();
  await page.keyboard.press('ArrowUp');
  await expect(gate).not.toHaveAttribute('aria-valuetext', '-40.0 dB');

  await page.keyboard.press('Home');
  await expect(gate).toHaveAttribute('aria-valuetext', '-40.0 dB');

  await page.keyboard.press('ArrowDown');
  await expect(gate).not.toHaveAttribute('aria-valuetext', '-40.0 dB');
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(gate).toHaveAttribute('aria-valuetext', '-40.0 dB');
});

test('the demo DI plays through the amp in WebAssembly', async ({ page }) => {
  await page.goto('./');
  const output = page.getByRole('progressbar', { name: 'Output peak' });
  await page.getByRole('button', { name: 'Play' }).click();
  // The meter reports dB; silence is below −60.
  await expect
    .poll(async () => Number(await output.getAttribute('aria-valuenow')), { timeout: 20_000 })
    .toBeGreaterThan(-40);
  await expect(page.getByRole('progressbar', { name: 'Input peak' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Gate open', exact: true })).toBeVisible({ timeout: 20_000 });
});

test.describe('with a microphone', () => {
  test.use({ permissions: ['microphone'] });

  test('the low-latency guitar input feeds the amp', async ({ page }) => {
    const logs: string[] = [];
    page.on('console', (message) => logs.push(message.text()));
    await page.goto('./');
    await page.getByRole('button', { name: 'Host settings' }).first().click();
    await page
      .locator('aside select', { has: page.locator('option', { hasText: 'Guitar · low latency' }) })
      .selectOption({ label: 'Guitar · low latency' });
    await page.getByRole('button', { name: 'Play' }).click();

    await expect.poll(() => logs.some((line) => line.includes('Centish live input')), { timeout: 20_000 }).toBe(true);
    const input = page.getByRole('progressbar', { name: 'Input peak' });
    await expect
      .poll(async () => Number(await input.getAttribute('aria-valuenow')), { timeout: 20_000 })
      .toBeGreaterThan(-60);
  });
});

test.describe('devices and latency', () => {
  test.use({ permissions: ['microphone'] });

  test('the latency meter reads a software loop of known delay', async ({ page }) => {
    await page.goto('./');
    const result = await page.evaluate(async () => {
      const measure = (globalThis as unknown as Record<string, (delay: number) => Promise<{ sent: number; heard: number; medianMs: number }>>)
        .centishMeasureLoop!;
      return { short: await measure(0.012), long: await measure(0.087) };
    });
    // Web Audio adds one 128-sample block to a loop through a delay.
    const block = (128 / 44_100) * 1000;
    for (const [loop, delayMs] of [[result.short, 12], [result.long, 87]] as const) {
      expect(loop.heard).toBe(loop.sent);
      expect(Math.abs(loop.medianMs - (delayMs + block))).toBeLessThan(0.3);
    }
  });

  test('the Devices panel lists the inputs and outputs, and remembers a choice', async ({ page }) => {
    await page.goto('./');
    await page.getByRole('button', { name: 'Devices' }).click();
    const dialog = page.getByRole('dialog', { name: 'Devices and latency' });
    await expect(dialog).toBeVisible();
    const input = dialog.getByLabel('Input device');
    await expect.poll(() => input.locator('option').count()).toBeGreaterThan(1);
    const second = await input.locator('option').nth(1).getAttribute('value');
    await input.selectOption(second!);
    await dialog.getByRole('button', { name: 'Close' }).click();

    await page.reload();
    await page.getByRole('button', { name: 'Devices' }).click();
    // The browser may rotate its ids between visits: the name finds the device.
    await expect(page.getByLabel('Input device').locator('option:checked')).toHaveText('Fake Audio Input 1');
  });

  test('the Devices panel meters the channels, and the guitar input follows the chosen one', async ({ page }) => {
    const logs: string[] = [];
    page.on('console', (message) => logs.push(message.text()));
    await page.goto('./');
    await page.getByRole('button', { name: 'Devices' }).click();
    const dialog = page.getByRole('dialog', { name: 'Devices and latency' });
    const channel = dialog.getByLabel('Input channel');
    await expect.poll(() => channel.locator('option').count()).toBeGreaterThan(1);
    await expect(dialog.getByRole('meter', { name: 'Channel 1 level' })).toBeVisible();
    await channel.selectOption({ label: 'Channel 1' });
    await dialog.getByRole('button', { name: 'Close' }).click();

    // The choice is kept, and the amp hears that channel.
    await page.reload();
    await page.getByRole('button', { name: 'Devices' }).click();
    await expect.poll(() => page.getByLabel('Input channel').locator('option:checked').textContent()).toBe('Channel 1');
    await page.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Host settings' }).first().click();
    await page
      .locator('aside select', { has: page.locator('option', { hasText: 'Guitar · low latency' }) })
      .selectOption({ label: 'Guitar · low latency' });
    await page.getByRole('button', { name: 'Play' }).click();
    await expect.poll(() => logs.some((line) => line.includes('Centish live input')), { timeout: 20_000 }).toBe(true);
    const input = page.getByRole('progressbar', { name: 'Input peak' });
    await expect
      .poll(async () => Number(await input.getAttribute('aria-valuenow')), { timeout: 20_000 })
      .toBeGreaterThan(-60);
  });

  test('a channel choice hears only that channel, and the mix hears them all', async ({ page }) => {
    await page.goto('./');
    const levels = await page.evaluate(async () => {
      const render = (globalThis as unknown as Record<string, (channel: number | undefined) => Promise<number>>).centishRenderChannel!;
      return { left: await render(0), right: await render(1), mixed: await render(undefined) };
    });
    // 0.5 on the left, silence on the right.
    expect(levels.left).toBeCloseTo(0.5, 2);
    expect(levels.right).toBeCloseTo(0, 3);
    expect(levels.mixed).toBeCloseTo(0.25, 2);
  });

  test('measuring without a loop says nothing came back', async ({ page }) => {
    await page.goto('./');
    await page.getByRole('button', { name: 'Devices' }).click();
    await page.getByRole('button', { name: 'Measure latency' }).click();
    await expect(page.locator('#centish-latency-status')).toContainText(/Round trip|No click came back/, { timeout: 15_000 });
  });
});

const presetMenu = (page: Page, name: string) => page.getByRole('button', { name: `Preset menu: ${name}`, exact: true });

test('the preset buttons and menu browse the factory presets, wrapping around', async ({ page }) => {
  await page.goto('./');
  await expect(presetMenu(page, 'Default')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  const matched = await panel(page);

  await page.getByRole('button', { name: 'Previous preset', exact: true }).click();
  await expect(presetMenu(page, 'No Equaliser')).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'EQ', exact: true }).getByRole('radio', { name: 'Out', exact: true }))
    .toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Next preset', exact: true }).click();
  await expect(presetMenu(page, 'Default')).toBeVisible();
  expect(await panel(page)).toEqual(matched);

  await presetMenu(page, 'Default').click();
  await page.getByRole('menuitem', { name: 'Open Crunch', exact: true }).click();
  await expect(presetMenu(page, 'Open Crunch')).toBeVisible();
  expect(await panel(page)).not.toEqual(matched);
});

test('an edit marks the preset modified, and Ctrl+Z takes the mark away', async ({ page }) => {
  await page.goto('./');
  const leadFat = page.getByRole('button', { name: 'Lead Fat', exact: true });
  await leadFat.click();
  await expect(presetMenu(page, 'Default, modified')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();

  await leadFat.press('Control+z');
  await expect(presetMenu(page, 'Default')).toBeVisible();
  await page.keyboard.press('Control+Shift+z');
  await expect(presetMenu(page, 'Default, modified')).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(presetMenu(page, 'Default')).toBeVisible();
});

test('A/B keeps two setups, each with its preset', async ({ page }) => {
  await page.goto('./');
  const compare = page.getByRole('radiogroup', { name: 'Compare A/B', exact: true });
  const a = await panel(page);
  await compare.getByRole('radio', { name: 'B', exact: true }).click();
  // B starts as A.
  expect(await panel(page)).toEqual(a);
  await page.getByRole('button', { name: 'Next preset', exact: true }).click();
  await expect(presetMenu(page, 'Clean Rhythm')).toBeVisible();
  const b = await panel(page);
  expect(b).not.toEqual(a);

  await compare.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(presetMenu(page, 'Default')).toBeVisible();
  expect(await panel(page)).toEqual(a);
  await page.getByRole('button', { name: 'Copy A to B', exact: true }).click();
  await compare.getByRole('radio', { name: 'B', exact: true }).click();
  await expect(presetMenu(page, 'Default')).toBeVisible();
  expect(await panel(page)).toEqual(a);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await compare.getByRole('radio', { name: 'B', exact: true }).click();
  await expect(presetMenu(page, 'Clean Rhythm')).toBeVisible();
  expect(await panel(page)).toEqual(b);
});

// A wheeled knob holds its edit open for 250 ms after the last step. Turn
// one, then press a one-step action at once: one Undo takes back only the
// action, and the next the knob.
async function wheelThenClick(page: Page, knob: Locator, target: Locator) {
  const box = await target.boundingBox(); if (!box) throw new Error('Missing target');
  await knob.hover();
  await expect(knob).not.toBeFocused();
  const started = Date.now();
  await page.mouse.wheel(0, -100);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  // Inside the 250 ms, or this test would prove nothing.
  const elapsed = Date.now() - started;
  test.info().annotations.push({ type: 'wheel to click', description: `${elapsed} ms` });
  expect(elapsed).toBeLessThan(250);
}

// The preset showing, the knob's turn marking it modified.
const presetEdited = (page: Page, name: string) =>
  page.getByRole('button', { name: `Preset menu: ${name}, modified`, exact: true });

async function expectUndoTip(page: Page, label: string) {
  await page.mouse.move(0, 0);
  await page.getByRole('button', { name: 'Undo', exact: true }).hover();
  await expect(page.getByText(`Undo: ${label}`, { exact: true })).toBeVisible();
}

test('Reset and A/B pressed right after a wheel edit are each undone first', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('./');
  const compare = page.getByRole('radiogroup', { name: 'Compare A/B', exact: true });
  const drive = page.getByRole('slider', { name: 'Lead Drive', exact: true });
  const undo = page.getByRole('button', { name: 'Undo', exact: true });

  // Reset, from a preset other than the defaults.
  await page.getByRole('button', { name: 'Next preset', exact: true }).click();
  await expect(presetMenu(page, 'Clean Rhythm')).toBeVisible();
  const rhythm = await panel(page);
  await wheelThenClick(page, drive, page.getByRole('button', { name: 'Reset', exact: true }));
  await expect(presetMenu(page, 'Default')).toBeVisible();
  await expectUndoTip(page, 'Reset amp');
  await undo.click();
  await expect(presetEdited(page, 'Clean Rhythm')).toBeVisible();
  const wheeled = await drive.getAttribute('aria-valuetext');
  expect(wheeled).not.toBe(rhythm['Lead Drive']);
  expect(await panel(page)).toEqual({ ...rhythm, 'Lead Drive': wheeled });
  await expectUndoTip(page, 'Change Lead Drive');
  await undo.click();
  expect(await panel(page)).toEqual(rhythm);

  // A/B, where B differs from A and so writes the knob.
  await compare.getByRole('radio', { name: 'B', exact: true }).click();
  await page.getByRole('button', { name: 'Previous preset', exact: true }).click();
  await expect(presetMenu(page, 'Default')).toBeVisible();
  await compare.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(presetMenu(page, 'Clean Rhythm')).toBeVisible();
  const a = await panel(page);
  await wheelThenClick(page, drive, compare.getByRole('radio', { name: 'B', exact: true }));
  await expect(presetMenu(page, 'Default')).toBeVisible();
  await expectUndoTip(page, 'Switch to B');
  await undo.click();
  await expect(presetEdited(page, 'Clean Rhythm')).toBeVisible();
  await expect(compare.getByRole('radio', { name: 'A', exact: true })).toHaveAttribute('aria-checked', 'true');
  const turned = await drive.getAttribute('aria-valuetext');
  expect(turned).not.toBe(a['Lead Drive']);
  expect(await panel(page)).toEqual({ ...a, 'Lead Drive': turned });
  await expectUndoTip(page, 'Change Lead Drive');
  await undo.click();
  expect(await panel(page)).toEqual(a);
  expect(errors).toEqual([]);
});

test('Copy L to R pressed right after a wheel edit is undone first', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('./');
  await page.getByRole('radio', { name: 'Input', exact: true }).click();
  const gain = page.getByRole('slider', { name: 'EQ Gain', exact: true });
  const flat = await gain.getAttribute('aria-valuetext');
  await page.getByRole('radio', { name: 'R', exact: true }).click();
  await expect(page.getByRole('slider', { name: 'EQ Gain R', exact: true })).toHaveAttribute('aria-valuetext', flat!);
  await page.getByRole('radio', { name: 'L', exact: true }).click();

  await wheelThenClick(page, gain, page.getByRole('button', { name: 'Copy L to R', exact: true }));
  const wheeled = await gain.getAttribute('aria-valuetext');
  expect(wheeled).not.toBe(flat);
  await expectUndoTip(page, 'Copy L to R');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(gain).toHaveAttribute('aria-valuetext', wheeled!);
  await page.getByRole('radio', { name: 'R', exact: true }).click();
  await expect(page.getByRole('slider', { name: 'EQ Gain R', exact: true })).toHaveAttribute('aria-valuetext', flat!);
  await page.getByRole('radio', { name: 'L', exact: true }).click();
  await expectUndoTip(page, 'Change EQ Gain');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(gain).toHaveAttribute('aria-valuetext', flat!);
  expect(errors).toEqual([]);
});

test('Save keeps the panel as a user preset, which the menu lists after a reload', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Next preset', exact: true }).click();
  await page.getByRole('button', { name: 'Lead Fat', exact: true }).click();
  await expect(presetMenu(page, 'Clean Rhythm, modified')).toBeVisible();
  const edited = await panel(page);

  // Also set non-default boost values on the Input page before saving.
  const lower = page.getByRole('radiogroup', { name: 'Lower panel', exact: true });
  await lower.getByRole('radio', { name: 'Input', exact: true }).click();
  await page.getByRole('button', { name: 'Input Boost', exact: true }).click();
  await page.getByRole('combobox', { name: 'Boost Type', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Super OD', exact: true }).click();
  const boostLevel = page.getByRole('slider', { name: 'Boost Level', exact: true });
  await boostLevel.focus();
  await page.keyboard.press('ArrowUp');
  const savedLevel = (await boostLevel.getAttribute('aria-valuetext'))!;
  expect(savedLevel).not.toBe('12.0 dB');

  await page.getByRole('button', { name: 'Save preset', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Save preset', exact: true });
  await expect(dialog).toBeVisible();
  // Prefilled with the preset showing, and selected: typing replaces it.
  await expect(dialog.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Clean Rhythm');
  await page.keyboard.type('Web Tone');
  await expect(dialog.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Web Tone');
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(presetMenu(page, 'Web Tone')).toBeVisible();

  // The browser keeps it (IndexedDB): after a reload, the menu lists it, and
  // it loads both the Amp page and the Input page boost settings.
  await page.reload();
  await page.getByRole('button', { name: /^Preset menu: / }).click();
  await page.getByRole('menuitem', { name: 'Default', exact: true }).click();
  await expect(presetMenu(page, 'Default')).toBeVisible();
  await presetMenu(page, 'Default').click();
  await page.getByRole('menuitem', { name: 'Web Tone', exact: true }).click();
  await expect(presetMenu(page, 'Web Tone')).toBeVisible();
  expect(await panel(page)).toEqual(edited);

  await page.getByRole('radiogroup', { name: 'Lower panel', exact: true }).getByRole('radio', { name: 'Input', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Input Boost', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('combobox', { name: 'Boost Type', exact: true })).toContainText('Super OD');
  await expect(page.getByRole('slider', { name: 'Boost Level', exact: true })).toHaveAttribute('aria-valuetext', savedLevel);
});

test('the Input page retains the boost through presets and A/B', async ({ page }) => {
  await page.goto('./');
  const lower = page.getByRole('radiogroup', { name: 'Lower panel', exact: true });
  const compare = page.getByRole('radiogroup', { name: 'Compare A/B', exact: true });
  await expect(lower.getByRole('radio', { name: 'Amp', exact: true })).toHaveAttribute('aria-checked', 'true');

  await lower.getByRole('radio', { name: 'Input', exact: true }).click();
  await expect(lower.getByRole('radio', { name: 'Input', exact: true })).toHaveAttribute('aria-checked', 'true');
  const toggle = page.getByRole('button', { name: 'Input Boost', exact: true });
  const type = page.getByRole('combobox', { name: 'Boost Type', exact: true });
  const level = page.getByRole('slider', { name: 'Boost Level', exact: true });

  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(type).toContainText('Neutral');
  await expect(level).toHaveAttribute('aria-valuetext', '12.0 dB');

  // Edit all three controls on A.
  await toggle.click();
  await type.click();
  await page.getByRole('menuitem', { name: 'T808', exact: true }).click();
  await level.focus();
  await page.keyboard.press('ArrowUp');
  const editedLevel = (await level.getAttribute('aria-valuetext'))!;
  expect(editedLevel).not.toBe('12.0 dB');

  // Switch to B (starts as A), then load Clean Rhythm (resets boost to Off / Neutral / 12.0 dB).
  await compare.getByRole('radio', { name: 'B', exact: true }).click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(type).toContainText('T808');
  await expect(level).toHaveAttribute('aria-valuetext', editedLevel);

  await page.getByRole('button', { name: 'Next preset', exact: true }).click();
  await expect(presetMenu(page, 'Clean Rhythm')).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(type).toContainText('Neutral');
  await expect(level).toHaveAttribute('aria-valuetext', '12.0 dB');

  // Return to A and verify the edited boost is still intact.
  await compare.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(type).toContainText('T808');
  await expect(level).toHaveAttribute('aria-valuetext', editedLevel);

  // Switch back to Amp and confirm the Amp page controls are back.
  await lower.getByRole('radio', { name: 'Amp', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Lead', exact: true })).toBeVisible();
});

test('the Input EQ responds to keyboard edits, switch, endpoints, Reset, A/B and plays demo DI', async ({ page }) => {
  await page.goto('./');
  const lower = page.getByRole('radiogroup', { name: 'Lower panel', exact: true });
  const compare = page.getByRole('radiogroup', { name: 'Compare A/B', exact: true });

  await lower.getByRole('radio', { name: 'Input', exact: true }).click();
  const eqToggle = page.getByRole('button', { name: 'Input EQ', exact: true });
  const eqType = page.getByRole('radiogroup', { name: 'EQ Type', exact: true });
  const freq = page.getByRole('slider', { name: 'EQ Frequency', exact: true });
  const q = page.getByRole('slider', { name: 'EQ Q', exact: true });
  const gain = page.getByRole('slider', { name: 'EQ Gain', exact: true });
  const lowCut = page.getByRole('slider', { name: 'Low Cut', exact: true });
  const highCut = page.getByRole('slider', { name: 'High Cut', exact: true });
  const definition = page.getByRole('slider', { name: 'Definition', exact: true });
  const band = page.getByRole('slider', { name: 'Input EQ band', exact: true });

  await expect(eqToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(eqType.getByRole('radio', { name: 'Peaking', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(q).toHaveAttribute('aria-valuetext', '0.707');
  await expect(gain).toHaveAttribute('aria-valuetext', '0.0 dB');
  await expect(lowCut).toHaveAttribute('aria-valuetext', 'Off');
  await expect(highCut).toHaveAttribute('aria-valuetext', 'Off');
  await expect(definition).toHaveAttribute('aria-valuetext', '0.0');
  await expect(band).toBeVisible();

  // Keyboard edits on knobs, Off endpoints, Type, and band handle.
  await eqToggle.click();
  await expect(eqToggle).toHaveAttribute('aria-pressed', 'true');
  await eqType.getByRole('radio', { name: 'Low Shelf', exact: true }).click();
  await expect(eqType.getByRole('radio', { name: 'Low Shelf', exact: true })).toHaveAttribute('aria-checked', 'true');

  await lowCut.focus();
  await page.keyboard.press('ArrowUp');
  await expect(lowCut).not.toHaveAttribute('aria-valuetext', 'Off');
  await page.keyboard.press('Home');
  await expect(lowCut).toHaveAttribute('aria-valuetext', 'Off');
  await page.keyboard.press('ArrowUp');
  const editedLowCut = (await lowCut.getAttribute('aria-valuetext'))!;

  await highCut.focus();
  await page.keyboard.press('ArrowDown');
  await expect(highCut).not.toHaveAttribute('aria-valuetext', 'Off');
  await page.keyboard.press('Home');
  await expect(highCut).toHaveAttribute('aria-valuetext', 'Off');

  await band.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowUp');
  const editedFreq = (await freq.getAttribute('aria-valuetext'))!;
  const editedGain = (await gain.getAttribute('aria-valuetext'))!;
  expect(Number(await freq.getAttribute('aria-valuenow')) / 1000).toBeCloseTo(1000 ** 0.01, 2);
  expect(editedGain).not.toBe('0.0 dB');

  // Turning Input EQ off preserves settings; turning it back on restores active EQ.
  await eqToggle.click();
  await expect(eqToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(gain).toHaveAttribute('aria-valuetext', editedGain);
  await expect(lowCut).toHaveAttribute('aria-valuetext', editedLowCut);
  await eqToggle.click();
  await expect(eqToggle).toHaveAttribute('aria-pressed', 'true');

  // Compare A/B retains distinct EQ states.
  await compare.getByRole('radio', { name: 'B', exact: true }).click();
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(eqToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(gain).toHaveAttribute('aria-valuetext', '0.0 dB');
  await expect(lowCut).toHaveAttribute('aria-valuetext', 'Off');

  await compare.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(eqToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(freq).toHaveAttribute('aria-valuetext', editedFreq);
  await expect(gain).toHaveAttribute('aria-valuetext', editedGain);
  await expect(lowCut).toHaveAttribute('aria-valuetext', editedLowCut);

  // Demo DI reaches the output meter while Input is selected with EQ active.
  const output = page.getByRole('progressbar', { name: 'Output peak' });
  await page.getByRole('button', { name: 'Play' }).click();
  await expect
    .poll(async () => Number(await output.getAttribute('aria-valuenow')), { timeout: 20_000 })
    .toBeGreaterThan(-40);
});


type WebStore = 'presets' | 'storage';
type WebDocument = {
  version: number;
  kind: 'preset' | 'project';
  schema: number;
  parameters: Record<string, unknown>;
  state: {
    compareSide?: 'a' | 'b';
    compareOther?: Record<string, unknown> | null;
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

const inputPairs = [
  ['inputBoost', 'rightInputBoost'], ['boostType', 'rightBoostType'],
  ['boostLevel', 'rightBoostLevel'], ['inEq', 'rightInEq'],
  ['inEqType', 'rightInEqType'], ['inEqFreq', 'rightInEqFreq'],
  ['inEqQ', 'rightInEqQ'], ['inEqGain', 'rightInEqGain'],
  ['inLowCut', 'rightInLowCut'], ['inHighCut', 'rightInHighCut'],
  ['definition', 'rightDefinition'],
] as const;
const leftInput = {
  inputBoost: true, boostType: 't808', boostLevel: Math.fround(17.3),
  inEq: true, inEqType: 'lowShelf', inEqFreq: 800,
  inEqQ: Math.fround(1.8), inEqGain: Math.fround(6.2),
  inLowCut: 300, inHighCut: 7000, definition: 4.5,
} as const;
const otherInput = {
  inputBoost: false, boostType: 'trebleBoost', boostLevel: 4.5,
  inEq: true, inEqType: 'highShelf', inEqFreq: 3200,
  inEqQ: Math.fround(2.8), inEqGain: Math.fround(-4.2),
  inLowCut: 90, inHighCut: 12000, definition: Math.fround(-5.4),
} as const;
const rightInput = {
  rightInputBoost: true, rightBoostType: 'superOd', rightBoostLevel: 21,
  rightInEq: false, rightInEqType: 'peaking', rightInEqFreq: 500,
  rightInEqQ: Math.fround(1.2), rightInEqGain: Math.fround(7.4),
  rightInLowCut: 200, rightInHighCut: 8500, rightDefinition: Math.fround(3.2),
} as const;
const projectKey = 'soundor:snapshot:v1';
const setupIds = ['input', 'gate', 'output', 'cab', 'double', 'spread', 'oversampling', 'bypass'];

function checkedWebDocument(value: unknown, store: WebStore): WebDocument {
  readSnapshot(JSON.stringify(value));
  if (!record(value) || value.version !== 1 || value.kind !== (store === 'presets' ? 'preset' : 'project')
    || (value.schema !== 3 && value.schema !== 4) || !record(value.parameters) || !record(value.state)
    || !record(value.plugin) || value.plugin.id !== 'local.fredi.centish'
    || typeof value.plugin.version !== 'string' || value.plugin.version === '') {
    throw new Error('Invalid web fixture envelope, kind or plugin');
  }
  const { version, schema, parameters, state } = value;
  const kind = store === 'presets' ? 'preset' : 'project';
  const { compareSide, compareOther } = state;
  if (compareSide !== undefined && compareSide !== 'a' && compareSide !== 'b') throw new Error('Invalid comparison side');
  if (compareOther !== undefined && compareOther !== null && !record(compareOther)) throw new Error('Invalid hidden setup');
  for (const [left, right] of inputPairs) {
    if (!Object.hasOwn(parameters, left) || (schema === 4 && !Object.hasOwn(parameters, right))) {
      throw new Error(`Missing Input source ${left}`);
    }
  }
  if (kind === 'project') {
    if (compareSide === undefined || ((schema === 3 || compareSide === 'b') && !record(compareOther))) {
      throw new Error('Historical project requires a complete hidden setup');
    }
    if (record(compareOther)) {
      for (const key of [...Object.keys(parameters).filter(id => !setupIds.includes(id)), 'preset']) {
        if (!Object.hasOwn(compareOther, key)) throw new Error(`Incomplete hidden setup: ${key}`);
      }
    }
  }
  return {
    ...value, version, kind, schema, parameters,
    state: { ...state, ...(compareSide === undefined ? {} : { compareSide }), ...(compareOther === undefined ? {} : { compareOther }) },
  };
}

// The raw transaction also lets the fixture test install malformed records deliberately.
async function webRecord(page: Page, store: WebStore, key: string, write?: { value: unknown }): Promise<unknown> {
  if ((store !== 'presets' && store !== 'storage')
    || (store === 'storage' ? key !== projectKey : !/^[A-Za-z0-9][A-Za-z0-9 -]{0,99}$/.test(key))) {
    throw new Error('Unexpected web fixture store or key');
  }
  return page.evaluate(({ store, key, write }) => new Promise<unknown>((resolve, reject) => {
    let database: IDBDatabase | undefined;
    let transaction: IDBTransaction | undefined;
    let settled = false;
    const finish = (error?: Error, value?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      database?.close();
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      try { transaction?.abort(); }
      catch (error) { finish(new Error(`IndexedDB fixture deadline; abort failed: ${String(error)}`)); return; }
      finish(new Error('IndexedDB fixture step exceeded 10 seconds'));
    }, 10_000);
    const request = indexedDB.open('soundor/local.fredi.centish', 2);
    request.onblocked = () => finish(new Error('IndexedDB fixture open blocked'));
    request.onerror = () => finish(new Error(`IndexedDB fixture open failed: ${request.error?.message}`));
    request.onupgradeneeded = () => {
      request.transaction?.abort();
      finish(new Error('Expected the application to create its database first'));
    };
    request.onsuccess = () => {
      database = request.result;
      if (settled) { database.close(); return; }
      try {
        transaction = database.transaction(store, write ? 'readwrite' : 'readonly');
        let result: unknown;
        transaction.oncomplete = () => finish(undefined, result);
        transaction.onabort = () => finish(new Error(`IndexedDB fixture transaction aborted: ${transaction?.error?.message}`));
        transaction.onerror = () => finish(new Error(`IndexedDB fixture transaction failed: ${transaction?.error?.message}`));
        const objectStore = transaction.objectStore(store);
        const operation = write ? objectStore.put(write.value, key) : objectStore.get(key);
        operation.onsuccess = () => { result = operation.result; };
        operation.onerror = () => finish(new Error(`IndexedDB fixture request failed: ${operation.error?.message}`));
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    };
  }), { store, key, write });
}

class MissingWebDocumentError extends Error {}

async function readWebDocument(page: Page, store: WebStore, key: string): Promise<WebDocument> {
  const text = await webRecord(page, store, key);
  if (text === undefined) throw new MissingWebDocumentError(`Missing web fixture: ${store}/${key}`);
  if (typeof text !== 'string') throw new Error(`Non-string web fixture: ${store}/${key}`);
  const value: unknown = JSON.parse(text);
  return checkedWebDocument(value, store);
}

async function writeWebDocument(page: Page, store: WebStore, key: string, document: WebDocument): Promise<void> {
  checkedWebDocument(document, store);
  await webRecord(page, store, key, { value: JSON.stringify(document) });
}

function schema3Document(current: WebDocument): WebDocument {
  checkedWebDocument(current, current.kind === 'preset' ? 'presets' : 'storage');
  if (current.schema !== 4) throw new Error('Expected an actual current save');
  if (current.kind === 'project' && !record(current.state.compareOther)) throw new Error('Missing historical hidden setup');
  const older = structuredClone(current);
  older.schema = 3;
  for (const [left, right] of inputPairs) {
    if (!Object.hasOwn(older.parameters, left)) throw new Error(`Missing Input source ${left}`);
    delete older.parameters[right];
    if (older.state.compareOther) {
      if (!Object.hasOwn(older.state.compareOther, left)) throw new Error(`Missing hidden Input source ${left}`);
      delete older.state.compareOther[right];
    }
  }
  return older;
}

function expectHistorical(older: WebDocument, current: WebDocument) {
  expect(older).toMatchObject({ version: 1, kind: current.kind, schema: 3, plugin: current.plugin });
  const rightIds: readonly string[] = inputPairs.map(([, right]) => right);
  expect(older.parameters).toEqual(Object.fromEntries(Object.entries(current.parameters).filter(([id]) => !rightIds.includes(id))));
  for (const [left, right] of inputPairs) {
    expect(older.parameters).toHaveProperty(left, current.parameters[left]);
    expect(older.parameters).not.toHaveProperty(right);
    if (current.kind === 'project') {
      expect(older.state.compareOther).toHaveProperty(left, current.state.compareOther?.[left]);
      expect(older.state.compareOther).not.toHaveProperty(right);
    }
  }
  if (current.kind === 'project') {
    expect(older.state.compareOther).toEqual(Object.fromEntries(
      Object.entries(current.state.compareOther!).filter(([id]) => !rightIds.includes(id)),
    ));
    expect(older.preset).toEqual(current.preset);
    expect({ ...older.state, compareOther: current.state.compareOther }).toEqual(current.state);
  } else expect(older.state).toEqual(current.state);
  expect({ ...older, schema: current.schema, parameters: current.parameters, state: current.state }).toEqual(current);
}

const matchingInputs = (left: typeof leftInput | typeof otherInput) => ({
  ...left, ...Object.fromEntries(inputPairs.map(([id, right]) => [right, left[id]])),
});

async function committedProject(page: Page, expected: Record<string, unknown>): Promise<WebDocument> {
  let committed: WebDocument | undefined;
  await expect.poll(async () => {
    let document: WebDocument;
    try { document = await readWebDocument(page, 'storage', projectKey); }
    catch (error) {
      if (error instanceof MissingWebDocumentError) return false;
      throw error;
    }
    try { expect(document).toMatchObject(expected); }
    catch { return false; }
    committed = document;
    return true;
  }, { timeout: 10_000 }).toBe(true);
  if (!committed) throw new Error('No matching committed project');
  return committed;
}

async function saveWebPreset(page: Page, name: string) {
  await page.getByRole('button', { name: 'Save preset', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Save preset', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(presetMenu(page, name)).toBeVisible();
  const project = await committedProject(page, { schema: 4, preset: { source: 'user', name } });
  if (!record(project.preset) || typeof project.preset.id !== 'string') throw new Error('Missing saved preset ID');
  const key = project.preset.id;
  return { key, document: await readWebDocument(page, 'presets', key) };
}

async function fixturePage(page: Page) {
  const context = page.context();
  const url = new URL('migration-fixtures', page.url()).href;
  await page.close();
  const storage = await context.newPage();
  await storage.route(url, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Fixture storage</title>' }));
  await storage.goto(url);
  return storage;
}

async function expectLeftControls(page: Page, left: typeof leftInput | typeof otherInput) {
  await page.getByRole('radiogroup', { name: 'Lower panel', exact: true }).getByRole('radio', { name: 'Input', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Input Boost', exact: true })).toHaveAttribute('aria-pressed', String(left.inputBoost));
  await expect(page.getByRole('button', { name: 'Input EQ', exact: true })).toHaveAttribute('aria-pressed', String(left.inEq));
  await expect(page.getByRole('combobox', { name: 'Boost Type', exact: true })).toContainText(left.boostType === 't808' ? 'T808' : 'Treble Boost');
  await expect(page.getByRole('radiogroup', { name: 'EQ Type', exact: true }).getByRole('radio', {
    name: left.inEqType === 'lowShelf' ? 'Low Shelf' : 'High Shelf', exact: true,
  })).toHaveAttribute('aria-checked', 'true');
  for (const [label, value] of [
    ['Boost Level', left.boostLevel], ['EQ Frequency', left.inEqFreq], ['EQ Q', left.inEqQ],
    ['EQ Gain', left.inEqGain], ['Low Cut', left.inLowCut], ['High Cut', left.inHighCut], ['Definition', left.definition],
  ] as const) {
    expect(Number(await page.getByRole('slider', { name: label, exact: true }).getAttribute('aria-valuenow')), label).toBeCloseTo(value, 3);
  }
}

test('the built web application migrates a schema 3 user preset', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('./');
  const historical = await saveWebPreset(page, 'Historical Web Input');
  const asymmetric = await saveWebPreset(page, 'Independent Web Input');
  const source = structuredClone(historical.document);
  Object.assign(source.parameters, leftInput);
  const older = schema3Document(source);
  expectHistorical(older, source);
  expect(older.parameters).toMatchObject(leftInput);
  const independent = structuredClone(asymmetric.document);
  Object.assign(independent.parameters, otherInput, rightInput);
  const storage = await fixturePage(page);
  await writeWebDocument(storage, 'presets', historical.key, older);
  await writeWebDocument(storage, 'presets', asymmetric.key, independent);
  expect(await readWebDocument(storage, 'presets', historical.key)).toEqual(older);
  await storage.goto('./');
  await storage.getByRole('button', { name: /^Preset menu: / }).click();
  await expect(storage.getByRole('menuitem', { name: 'Historical Web Input', exact: true })).toBeVisible();
  await storage.getByRole('menuitem', { name: 'Independent Web Input', exact: true }).click();
  await expect(presetMenu(storage, 'Independent Web Input')).toBeVisible();
  await committedProject(storage, { schema: 4, parameters: { ...otherInput, ...rightInput } });
  await presetMenu(storage, 'Independent Web Input').click();
  await storage.getByRole('menuitem', { name: 'Historical Web Input', exact: true }).click();
  await expect(presetMenu(storage, 'Historical Web Input')).toBeVisible();
  await expectLeftControls(storage, leftInput);
  const verified = await saveWebPreset(storage, 'Verified Historical Input');
  expect(verified.document).toMatchObject({ version: 1, kind: 'preset', schema: 4, parameters: matchingInputs(leftInput) });
  const unchanged = await readWebDocument(storage, 'presets', historical.key);
  expect(unchanged).toEqual(older);
  await test.info().attach('historical-preset-readback', {
    contentType: 'application/json', body: JSON.stringify({ source: unchanged, recalled: verified.document }, null, 2),
  });
});

test('the built web application migrates the saved session and hidden comparison', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('./');
  await page.getByRole('button', { name: 'Next preset', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Compare A/B', exact: true }).getByRole('radio', { name: 'B', exact: true }).click();
  await page.getByRole('button', { name: /^Preset menu: / }).click();
  await page.getByRole('menuitem', { name: 'Singing Lead', exact: true }).click();
  const current = await committedProject(page, {
    schema: 4, preset: { id: 'lead' }, state: { compareSide: 'b', compareOther: { preset: { id: 'clean' } } },
  });
  Object.assign(current.parameters, otherInput);
  Object.assign(current.state.compareOther!, leftInput);
  const older = schema3Document(current);
  expectHistorical(older, current);
  const storage = await fixturePage(page);
  await writeWebDocument(storage, 'storage', projectKey, older);
  expect(await readWebDocument(storage, 'storage', projectKey)).toEqual(older);
  await storage.goto('./');
  const compare = storage.getByRole('radiogroup', { name: 'Compare A/B', exact: true });
  await expect(compare.getByRole('radio', { name: 'B', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(presetMenu(storage, 'Singing Lead, modified')).toBeVisible();
  await expectLeftControls(storage, otherInput);
  // Cab is outside both A/B snapshots; its edit identifies a newly committed schema-4 project.
  const cab = storage.getByRole('button', { name: 'Cab', exact: true });
  await cab.click();
  const migrated = await committedProject(storage, {
    schema: 4, parameters: { ...matchingInputs(otherInput), cab: !current.parameters.cab },
    state: { compareSide: 'b', compareOther: matchingInputs(leftInput) },
  });
  expect(migrated.parameters).toEqual({ ...older.parameters, ...matchingInputs(otherInput), cab: !current.parameters.cab });
  expect(migrated.state).toEqual({ ...older.state, compareOther: { ...older.state.compareOther, ...matchingInputs(leftInput) } });
  expect(migrated.preset).toEqual(older.preset);
  await compare.getByRole('radio', { name: 'A', exact: true }).click();
  await expect(presetMenu(storage, 'Clean Rhythm, modified')).toBeVisible();
  await expectLeftControls(storage, leftInput);
  await committedProject(storage, {
    schema: 4, preset: { id: 'clean' }, parameters: matchingInputs(leftInput),
    state: { compareSide: 'a', compareOther: { ...matchingInputs(otherInput), preset: { id: 'lead' } } },
  });
  await compare.getByRole('radio', { name: 'B', exact: true }).click();
  await expect(presetMenu(storage, 'Singing Lead, modified')).toBeVisible();
  await committedProject(storage, { schema: 4, parameters: matchingInputs(otherInput), state: { compareSide: 'b', compareOther: matchingInputs(leftInput) } });
  await storage.reload();
  await expect(presetMenu(storage, 'Singing Lead, modified')).toBeVisible();
  await expectLeftControls(storage, otherInput);
  await expect(compare.getByRole('radio', { name: 'B', exact: true })).toHaveAttribute('aria-checked', 'true');
  await cab.click();
  const reloaded = await committedProject(storage, {
    schema: 4, parameters: { ...matchingInputs(otherInput), cab: current.parameters.cab },
    state: { compareSide: 'b', compareOther: matchingInputs(leftInput) },
  });
  expect(reloaded).toEqual({ ...migrated, parameters: { ...migrated.parameters, cab: current.parameters.cab } });
  await test.info().attach('historical-project-readback', {
    contentType: 'application/json', body: JSON.stringify({ migrated, reloaded }, null, 2),
  });
});

test('web migration fixtures contain only historical Input members', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('./');
  const saved = await saveWebPreset(page, 'Web Fixture Source');
  await page.getByRole('radiogroup', { name: 'Compare A/B', exact: true }).getByRole('radio', { name: 'B', exact: true }).click();
  const current = await committedProject(page, { schema: 4, state: { compareSide: 'b', compareOther: { preset: { id: saved.key } } } });
  Object.assign(current.parameters, otherInput);
  Object.assign(current.state.compareOther!, leftInput);
  const sourcePreset = structuredClone(saved.document);
  Object.assign(sourcePreset.parameters, leftInput);
  const historicalPreset = schema3Document(sourcePreset);
  const historicalProject = schema3Document(current);
  expectHistorical(historicalPreset, sourcePreset);
  expectHistorical(historicalProject, current);
  expect(historicalPreset.parameters).toMatchObject(leftInput);
  expect(historicalProject.parameters).toMatchObject(otherInput);
  expect(historicalProject.state.compareOther).toMatchObject(leftInput);
  expect(current.schema).toBe(4);
  expect(sourcePreset.schema).toBe(4);
  for (const [, right] of inputPairs) {
    expect(current.parameters).toHaveProperty(right);
    expect(current.state.compareOther).toHaveProperty(right);
    expect(sourcePreset.parameters).toHaveProperty(right);
  }
  const storage = await fixturePage(page);
  await writeWebDocument(storage, 'presets', saved.key, historicalPreset);
  await writeWebDocument(storage, 'storage', projectKey, historicalProject);
  expect(await readWebDocument(storage, 'presets', saved.key)).toEqual(historicalPreset);
  expect(await readWebDocument(storage, 'storage', projectKey)).toEqual(historicalProject);
  // One corrupt read must invalidate polling even when the next read would be healthy.
  await storage.evaluate(() => {
    const get = IDBObjectStore.prototype.get;
    let corrupt = true;
    IDBObjectStore.prototype.get = function (key) {
      const request = get.call(this, key);
      if (this.name === 'storage' && key === 'soundor:snapshot:v1' && corrupt) {
        corrupt = false;
        request.addEventListener('success', () => Object.defineProperty(request, 'result', { value: '{}' }));
      }
      return request;
    };
  });
  await expect(committedProject(storage, { schema: 3 })).rejects.toThrow(/unsupported Soundor snapshot/);
  expect(await readWebDocument(storage, 'storage', projectKey)).toEqual(historicalProject);
  await storage.reload();
  await expect(readWebDocument(storage, 'presets', 'Missing fixture')).rejects.toThrow(/missing/i);
  await expect(readWebDocument(storage, 'storage', 'wrong key')).rejects.toThrow(/store or key/);
  for (const invalid of [
    42, '{', JSON.stringify({}), JSON.stringify({ ...saved.document, version: 99 }),
    JSON.stringify({ ...saved.document, kind: 'project' }),
    JSON.stringify({ ...saved.document, schema: 2 }),
    JSON.stringify({ ...saved.document, plugin: { id: 'other.plugin', version: '1' } }),
    JSON.stringify({ ...saved.document, parameters: {} }),
  ]) {
    await webRecord(storage, 'presets', saved.key, { value: invalid });
    await expect(readWebDocument(storage, 'presets', saved.key)).rejects.toThrow();
  }
  const incomplete = structuredClone(current);
  delete incomplete.state.compareOther!.inEqFreq;
  expect(() => schema3Document(incomplete)).toThrow(/hidden setup/);
  const missingSource = structuredClone(sourcePreset);
  delete missingSource.parameters.inEqFreq;
  expect(() => schema3Document(missingSource)).toThrow(/Input source/);
  await expect(writeWebDocument(storage, 'storage', projectKey, incomplete)).rejects.toThrow(/hidden setup/);
  await writeWebDocument(storage, 'presets', saved.key, historicalPreset);
  // Abort a real request, rather than supplying a successful fake IndexedDB result.
  await storage.evaluate(() => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      const request = get.call(this, key);
      this.transaction.abort();
      return request;
    };
  });
  await expect(readWebDocument(storage, 'presets', saved.key)).rejects.toThrow(/abort/i);
  await storage.reload();
  expect(await readWebDocument(storage, 'presets', saved.key)).toEqual(historicalPreset);
});
