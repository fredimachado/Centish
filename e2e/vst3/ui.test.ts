import { launchPlugin, sine } from '@soundor/vitest-e2e';
import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';

const editorSizes = [
  [900, 576], [1200, 768], [1500, 960], [1800, 1152],
  [2100, 1344], [2400, 1536], [3000, 1920], [3600, 2304],
] as const;

test('page icons and radio focus remain usable at supported sizes', async () => {
  const plugin = await launchPlugin({ scale: 1 });
  let editingSide = 'L';
  for (const [width, height] of [editorSizes[0], editorSizes[1], editorSizes[7]]) {
    await plugin.host.resizeEditor(width, height);
    await plugin.getByRole('adjustable', { name: 'Output', exact: true }).press('Tab');
    await expect(plugin.getByRole('radio', { name: 'Amp', exact: true })).toHaveFocus();
    for (const name of ['Input', 'Amp']) {
      const radio = plugin.getByRole('radio', { name, exact: true });
      await radio.click({ position: { x: 44, y: 18 } });
      await expect(radio).toBeChecked(); await expect(radio).toHaveFocus();
      const node = await radio.getNode(), tree = await plugin.driver.getTree();
      const children = node.children.map(id => tree.nodes.find(child => child.ref.id === id)!);
      expect(children.map(child => child.type)).toEqual(['Svg', 'Text']);
      const icon = children[0]!, caption = children[1]!;
      expect(Math.abs(icon.bounds.width - 20)).toBeLessThanOrEqual(1);
      expect(Math.abs(icon.bounds.height - 20)).toBeLessThanOrEqual(1);
      expect(icon.bounds.y + icon.bounds.height).toBeLessThan(caption.bounds.y);
      expect(Math.abs(icon.bounds.x + icon.bounds.width / 2 - caption.bounds.x - caption.bounds.width / 2)).toBeLessThan(1);
      expect(Math.abs(node.bounds.height - 56)).toBeLessThanOrEqual(1);
    }
    const amp = plugin.getByRole('radio', { name: 'Amp', exact: true });
    await amp.press('ArrowLeft'); await expect(plugin.getByRole('radio', { name: 'Input', exact: true })).toHaveFocus();
    await plugin.getByRole('radio', { name: 'Input', exact: true }).press('Tab');
    await expect(plugin.getByRole('radio', { name: editingSide, exact: true })).toHaveFocus();
    await plugin.getByRole('radio', { name: editingSide, exact: true }).press('ArrowRight');
    editingSide = editingSide === 'L' ? 'R' : 'L';
    await expect(plugin.getByRole('radio', { name: editingSide, exact: true })).toHaveFocus();
    await amp.click();
  }
}, 120_000);

test('marker wheel remains usable at supported sizes', async () => {
  const plugin = await launchPlugin({ scale: 1 });
  await plugin.getByRole('radio', { name: 'Input', exact: true }).click();
  for (const [width, height] of [editorSizes[0], editorSizes[1], editorSizes[7]]) {
    await plugin.host.resizeEditor(width, height);
    for (const side of ['L', 'R']) for (const double of [false, true]) {
      await plugin.getByRole('radio', { name: side, exact: true }).click();
      await plugin.parameter('Double').set(double ? 1 : 0);
      const suffix = side === 'L' ? '' : ' R', other = side === 'L' ? ' R' : '';
      await plugin.parameter(`Input EQ${suffix}`).set(0);
      await plugin.parameter(`EQ Q${suffix}`).set({ plain: 1.5 });
      const before = await plugin.parameter(`EQ Q${suffix}`).get();
      const original = await Promise.all([`EQ Frequency${suffix}`, `EQ Gain${suffix}`, `EQ Q${other}`].map(async name => (await plugin.parameter(name).get()).plain));
      const marker = plugin.getByRole('adjustable', { name: `Input EQ band${suffix}`, exact: true });
      await marker.scroll({ deltaY: -10 });
      await plugin.driver.pointer.wheel({ deltaY: -1000 });
      await plugin.driver.pointer.wheel({ deltaY: 10, modifiers: ['Shift'] });
      await expect.poll(async () => (await plugin.parameter(`EQ Q${suffix}`).get()).normalized).toBeCloseTo(before.normalized + 0.019, 5);
      console.log('marker wheel', { width, height, side, double, eq: 'off', before: before.plain, after: (await plugin.parameter(`EQ Q${suffix}`).get()).plain });
      await expect(plugin.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
      await plugin.getByRole('button', { name: 'Undo', exact: true }).click();
      await expect.poll(async () => (await plugin.parameter(`EQ Q${suffix}`).get()).plain).toBe(before.plain);
      await expect(plugin.getByRole('button', { name: 'Undo', exact: true })).not.toBeEnabled();
      await plugin.getByRole('button', { name: 'Redo', exact: true }).click();
      await expect.poll(async () => (await plugin.parameter(`EQ Q${suffix}`).get()).normalized).toBeCloseTo(before.normalized + 0.019, 5);
      await plugin.getByRole('button', { name: 'Undo', exact: true }).click();
      expect(await Promise.all([`EQ Frequency${suffix}`, `EQ Gain${suffix}`, `EQ Q${other}`].map(async name => (await plugin.parameter(name).get()).plain))).toEqual(original);
      expect((await plugin.parameter(`Input EQ${suffix}`).get()).normalized).toBe(0);
      const plot = plugin.getByRole('image', { name: `Input EQ response${suffix}`, exact: true });
      const bounds = await plot.getBounds();
      await plugin.driver.pointer.wheel({ x: bounds.x + 50, y: bounds.y + 190, deltaY: -10 });
      expect((await plugin.parameter(`EQ Q${suffix}`).get()).plain).toBe(before.plain);
    }
  }
}, 120_000);

test('layered Input responses keep one selected marker at supported sizes', async () => {
  const plugin = await launchPlugin({ scale: 1 });
  await plugin.getByRole('radio', { name: 'Input', exact: true }).click();
  await plugin.parameter('Input EQ').set(1);
  await plugin.parameter('Input EQ R').set(1);
  for (const [width, height] of [editorSizes[0], editorSizes[1], editorSizes[7]]) {
    await plugin.host.resizeEditor(width, height);
    for (const side of ['L', 'R']) for (const double of [false, true]) {
      await plugin.getByRole('radio', { name: side, exact: true }).click();
      await plugin.parameter('Double').set(double ? 1 : 0);
      const suffix = side === 'L' ? '' : ' R', other = side === 'L' ? ' R' : '';
      await plugin.parameter(`EQ Frequency${suffix}`).set({ plain: 1000 });
      await plugin.parameter(`EQ Gain${suffix}`).set({ plain: 6 });
      await plugin.parameter(`EQ Frequency${other}`).set({ plain: 4000 });
      await plugin.parameter(`EQ Gain${other}`).set({ plain: -6 });
      const tree = await plugin.driver.getTree();
      expect(tree.nodes.filter(node => node.accessibility?.['role'] === 'adjustable' && String(node.accessibility?.['name']).startsWith('Input EQ band'))).toHaveLength(1);
      const marker = plugin.getByRole('adjustable', { name: `Input EQ band${suffix}`, exact: true });
      await marker.drag({ deltaX: 20, deltaY: -10 });
      expect((await plugin.parameter(`EQ Frequency${suffix}`).get()).plain).toBeGreaterThan(1000);
      expect((await plugin.parameter(`EQ Gain${suffix}`).get()).plain).toBeGreaterThan(6);
      expect((await plugin.parameter(`EQ Gain${other}`).get()).plain).toBe(-6);
      await marker.press('ArrowDown');
      await plugin.getByRole('button', { name: side === 'L' ? 'Copy R to L' : 'Copy L to R', exact: true }).click();
      await expect(marker).toHaveValueText('4000 Hz, -6.0 dB');
      await marker.press('ArrowUp');
      expect((await plugin.parameter(`EQ Gain${suffix}`).get()).plain).toBeGreaterThan(-6);
    }
  }
}, 120_000);

test('Input selection and copy controls fit and respond at supported sizes', async () => {
  const plugin = await launchPlugin({ scale: 1 });
  await plugin.getByRole('radio', { name: 'Input', exact: true }).click();
  for (const [width, height] of [editorSizes[0], editorSizes[1], editorSizes[7]]) {
    await plugin.host.resizeEditor(width, height);
    for (const side of ['L', 'R']) {
      await plugin.getByRole('radio', { name: side, exact: true }).click();
      const suffix = side === 'L' ? '' : ' R';
      const plot = plugin.getByRole('image', { name: `Input EQ response${suffix}`, exact: true });
      const bounds = await plot.getBounds();
      for (const double of [false, true]) {
        await plugin.parameter('Double').set(double ? 1 : 0);
        await expect(plugin.getByRole('radio', { name: side, exact: true })).toBeChecked();
        expect(await plot.getBounds()).toEqual(bounds);
        if (!double) await expect(plugin.getByText('Right input is inactive until Double is on.', { exact: true })).toBeVisible();
        const knob = plugin.getByRole('adjustable', { name: `Boost Level${suffix}`, exact: true });
        await plugin.parameter(`Boost Level${suffix}`).set({ plain: 12 });
        await expect(knob).toHaveValueText('12.0 dB');
        await knob.press('ArrowUp');
        await expect.poll(async () => (await plugin.parameter(`Boost Level${suffix}`).get()).plain).toBeGreaterThan(12);
        // L | R shares the editing bar with the copies: same centre line, not stretched to the bar.
        const selector = await plugin.getByRole('radiogroup', { name: 'Input side', exact: true }).getBounds();
        const radio = await plugin.getByRole('radio', { name: side, exact: true }).getBounds();
        for (const label of ['Copy L to R', 'Copy R to L']) {
          const button = plugin.getByRole('button', { name: label, exact: true });
          const box = await button.getBounds();
          expect(Math.abs(radio.y + radio.height / 2 - box.y - box.height / 2)).toBeLessThanOrEqual(1);
          expect(selector.height).toBeLessThan(box.height + 12);
          expect(Math.abs(box.width - 110)).toBeLessThanOrEqual(1);
          expect(box.y).toBeGreaterThan(332);
          expect(box.y + box.height).toBeLessThan(692);
          await button.click();
        }
      }
    }
  }
}, 120_000);

test('the editor opens at its design size and accepts every Live scale', async () => {
  const plugin = await launchPlugin({ scale: 1 });
  expect(await plugin.openEditor({ scale: 1 })).toMatchObject({ width: 1200, height: 768, scale: 1 });
  for (const [width, height] of editorSizes) {
    expect(await plugin.host.resizeEditor(width, height)).toMatchObject({ width, height, scale: 1 });
  }
}, 120_000);

test('editor constraints reject sizes beyond both limits', async () => {
  const descriptor: unknown = JSON.parse(await readFile('.soundor/generated/runtimes/vst3/descriptor.json', 'utf8'));
  expect.soft(descriptor).toMatchObject({ editor: {
    width: 1200, height: 768, minWidth: 900, minHeight: 576, maxWidth: 3600, maxHeight: 2304,
    scale: true, keepAspectRatio: true,
  } });
  const plugin = await launchPlugin({ scale: 1 });
  expect.soft(await plugin.host.resizeEditor(800, 480)).toMatchObject({ width: 900, height: 576 });
  expect.soft(await plugin.host.resizeEditor(4000, 2400)).toMatchObject({ width: 3600, height: 2304 });
}, 120_000);

test('all editor rows and both lower pages fit the design', async () => {
  const plugin = await launchPlugin({ scale: 1 });
  await plugin.getByRole('adjustable', { name: 'Volume', exact: true }).waitFor();
  for (const page of ['Amp', 'Input']) {
    await plugin.getByRole('radio', { name: page, exact: true }).click();
    const tree = await plugin.driver.getTree();
    const root = tree.nodes.find(node => node.parent === null && node.children.length === 1);
    const app = tree.nodes.find(node => node.ref.id === root?.children[0]);
    expect(app?.bounds).toEqual({ x: 0, y: 0, width: 1200, height: 768 });
    const rows = app?.children.map(id => tree.nodes.find(node => node.ref.id === id)?.bounds);
    expect(rows).toEqual([
      { x: 0, y: 0, width: 1200, height: 88 },
      { x: 0, y: 88, width: 1200, height: 48 },
      { x: 0, y: 136, width: 1200, height: 196 },
      { x: 0, y: 332, width: 1200, height: 360 },
      { x: 0, y: 692, width: 1200, height: 76 },
    ]);
    for (const node of tree.nodes.filter(node => node.visible)) {
      let ancestor = node;
      while (ancestor.parent && !app?.children.includes(ancestor.ref.id)) {
        const parent = tree.nodes.find(candidate => candidate.ref.id === ancestor.parent);
        if (!parent) break;
        ancestor = parent;
      }
      if (!app?.children.includes(ancestor.ref.id)) continue;
      expect(node.bounds.x, node.ref.id).toBeGreaterThanOrEqual(ancestor.bounds.x - 1);
      expect(node.bounds.y, node.ref.id).toBeGreaterThanOrEqual(ancestor.bounds.y - 1);
      expect(node.bounds.x + node.bounds.width, node.ref.id).toBeLessThanOrEqual(ancestor.bounds.x + ancestor.bounds.width + 1);
      expect(node.bounds.y + node.bounds.height, node.ref.id).toBeLessThanOrEqual(ancestor.bounds.y + ancestor.bounds.height + 1);
    }
    // Slider tracks extend past their internal travel box; compare composed siblings, not those internals.
    const lower = tree.nodes.find(node => node.ref.id === app?.children[3]);
    const pageView = tree.nodes.find(node => node.ref.id === lower?.children.at(-1));
    // Input: the page holds one frame, the L | R bar above a row of Input Boost and Input EQ.
    const frame = page === 'Input' ? tree.nodes.find(node => node.ref.id === pageView?.children[0]) : undefined;
    const pageContent = page === 'Input' ? tree.nodes.find(node => node.ref.id === frame?.children.at(-1)) : pageView;
    const eqContent = page === 'Input' ? tree.nodes.find(node => node.ref.id === pageContent?.children.at(-1)) : undefined;
    for (const [parent, gap] of [[pageContent, page === 'Amp' ? 32 : 24], [eqContent, 32]] as const) {
      if (!parent) continue;
      const children = parent.children.map(id => tree.nodes.find(node => node.ref.id === id)!);
      for (let index = 1; index < children.length; index++) {
        const previous = children[index - 1]!;
        const next = children[index]!;
        expect(next.bounds.x - previous.bounds.x - previous.bounds.width).toBeCloseTo(gap, 0);
      }
    }
    for (const id of [...(app?.children ?? []), pageContent?.ref.id, eqContent?.ref.id]) {
      const children = tree.nodes.filter(node => node.parent === id && node.visible && node.bounds.width > 0);
      for (let index = 1; index < children.length; index++) {
        const previous = children[index - 1]!;
        const next = children[index]!;
        expect(next.bounds.x - previous.bounds.x - previous.bounds.width, `${page}: ${id}`).toBeGreaterThanOrEqual(0);
      }
    }
    const rail = await plugin.getByRole('radiogroup', { name: 'Lower panel', exact: true }).getBounds();
    expect(rail.x).toBe(24);
    expect(rail.width).toBe(96);
    let previousRight = 0;
    for (const name of ['Input', 'Gate', 'Volume', 'Treble', 'Bass', 'Middle', 'Lead Drive', 'Lead Master', 'Master', 'Output']) {
      const knob = await plugin.getByRole('adjustable', { name, exact: true }).getBounds();
      expect(knob.x - previousRight, name).toBeGreaterThan(0);
      previousRight = knob.x + knob.width;
    }
    for (const name of ['Input', 'Gate', 'Output']) {
      const knob = await plugin.getByRole('adjustable', { name, exact: true }).getNode();
      const group = tree.nodes.find(node => node.ref.id === knob.parent);
      const cell = tree.nodes.find(node => node.ref.id === group?.parent);
      expect(cell?.bounds?.width).toBe(96);
    }
    for (const name of ['Input peak', 'Output peak']) {
      expect((await plugin.getByRole('progressbar', { name, exact: true }).getBounds()).width).toBe(300);
    }
    if (page === 'Input') {
      const boost = await plugin.getByRole('togglebutton', { name: 'Input Boost', exact: true }).getNode();
      expect(tree.nodes.find(node => node.ref.id === boost.parent)?.bounds?.width).toBe(232);
      const boostType = await plugin.getByRole('combobox', { name: 'Boost Type', exact: true }).getBounds();
      const boostLevel = await plugin.getByRole('adjustable', { name: 'Boost Level', exact: true }).getBounds();
      expect(boostType.width).toBe(200);
      expect.soft(Math.abs(boostType.x + boostType.width / 2 - boostLevel.x - boostLevel.width / 2), 'Boost Type centers on Boost Level').toBeLessThanOrEqual(1);
      expect((await plugin.getByRole('image', { name: 'Input EQ response', exact: true }).getBounds())).toMatchObject({ width: 328, height: 214 });
      const frequency = await plugin.getByRole('adjustable', { name: 'EQ Frequency', exact: true }).getNode();
      const knob = tree.nodes.find(node => node.ref.id === frequency.parent);
      const cell = tree.nodes.find(node => node.ref.id === knob?.parent);
      const row = tree.nodes.find(node => node.ref.id === cell?.parent);
      expect(cell?.bounds.width).toBe(113);
      expect(row?.bounds.width).toBe(367);
    } else {
      const mode = await plugin.getByRole('radiogroup', { name: 'EQ', exact: true }).getNode();
      const allocation = tree.nodes.find(node => node.ref.id === mode.parent);
      expect(allocation?.bounds.width).toBe(216);
      expect(allocation).toBeDefined();
      if (!allocation) throw new Error('Missing Graphic EQ mode allocation');
      expect.soft(Math.abs(mode.bounds.x + mode.bounds.width / 2 - allocation.bounds.x - allocation.bounds.width / 2), 'Graphic EQ mode centers in its allocation').toBeLessThanOrEqual(1);
      expect((await plugin.getByRole('adjustable', { name: 'EQ 750', exact: true }).getBounds()).height).toBe(160);
      const switches = await plugin.getByText('SWITCHES', { exact: true }).getBounds();
      const graphic = await plugin.getByText('GRAPHIC EQ', { exact: true }).getBounds();
      expect(Math.abs(switches.y - graphic.y)).toBeLessThanOrEqual(1);
    }
  }
}, 120_000);

test('resizing preserves the active page and graph editing', async () => {
  const plugin = await launchPlugin({ scale: 1 });
  const input = plugin.getByRole('radio', { name: 'Input', exact: true });
  let previousFrequency: number | undefined;
  let previousGain: number | undefined;
  await input.click();
  for (const [width, height] of [editorSizes[0], editorSizes[1], editorSizes[7]]) {
    expect(await plugin.host.resizeEditor(width, height)).toMatchObject({ width, height });
    await expect(input).toBeChecked();
    await plugin.parameter('EQ Frequency').set({ plain: 1000 });
    await plugin.parameter('EQ Gain').set({ plain: 0 });
    await expect(plugin.getByRole('adjustable', { name: 'EQ Frequency', exact: true })).toHaveValueText('1000 Hz');
    await expect(plugin.getByRole('adjustable', { name: 'EQ Gain', exact: true })).toHaveValueText('0.0 dB');
    await plugin.getByRole('adjustable', { name: 'Input EQ band', exact: true }).drag({ deltaX: 30, deltaY: -20 });
    await expect.poll(async () => (await plugin.parameter('EQ Frequency').get()).plain).toBeGreaterThan(1200);
    await expect.poll(async () => (await plugin.parameter('EQ Gain').get()).plain).toBeGreaterThan(1);
    const frequency = (await plugin.parameter('EQ Frequency').get()).plain;
    const gain = (await plugin.parameter('EQ Gain').get()).plain;
    if (previousFrequency !== undefined && previousGain !== undefined) {
      expect(frequency / previousFrequency).toBeCloseTo(1, 1);
      expect(gain / previousGain).toBeCloseTo(1, 1);
    }
    previousFrequency = frequency;
    previousGain = gain;
  }
}, 120_000);

test('editor controls remain usable at both limits and default', async () => {
  const plugin = await launchPlugin({ scale: 1 });
  for (const [width, height] of [editorSizes[0], editorSizes[1], editorSizes[7]]) {
    expect(await plugin.host.resizeEditor(width, height)).toMatchObject({ width, height });
    await plugin.getByRole('button', { name: 'Reset', exact: true }).click();
    const cab = plugin.getByRole('togglebutton', { name: 'Cab', exact: true });
    const before = (await plugin.parameter('Cab').get()).normalized;
    await cab.press(' ');
    await expect(cab).toHaveFocus();
    await expect(plugin.parameter('Cab')).toHaveNormalizedValue(1 - before);
    await plugin.getByRole('button', { name: 'Preset menu: Default', exact: true }).click();
    await expect(plugin.getByRole('menuitem', { name: 'Singing Lead', exact: true })).toBeVisible();
    await plugin.keyboard.press('Escape');
    await plugin.getByRole('button', { name: 'Save preset', exact: true }).click();
    await expect(plugin.getByRole('dialog', { name: 'Save preset', exact: true })).toBeVisible();
    await plugin.keyboard.press('Escape');
    const volume = plugin.getByRole('adjustable', { name: 'Volume', exact: true });
    await volume.press('ArrowUp');
    await expect(volume).toHaveFocus();
    await expect.poll(async () => (await plugin.parameter('Volume').get()).plain).toBeCloseTo(5.6);
    await plugin.getByRole('radio', { name: 'Amp', exact: true }).click();
    await plugin.parameter('EQ 750').set({ plain: 0 });
    await plugin.getByRole('adjustable', { name: 'EQ 750', exact: true }).drag({ deltaY: -20 });
    await expect.poll(async () => (await plugin.parameter('EQ 750').get()).plain).toBeGreaterThan(0);
    await plugin.getByRole('radio', { name: '16x', exact: true }).click();
    await expect(plugin.parameter('Oversampling')).toHaveNormalizedValue(1);
    await plugin.getByRole('radio', { name: 'Input', exact: true }).click();
    await plugin.getByRole('combobox', { name: 'Boost Type', exact: true }).click();
    await plugin.getByRole('menuitem', { name: 'Treble Boost', exact: true }).click();
    await expect(plugin.parameter('Boost Type')).toHaveNormalizedValue(1);
    await plugin.parameter('EQ Gain').set({ plain: -12 });
    await expect(plugin.getByRole('adjustable', { name: 'EQ Gain', exact: true })).toHaveValueText('-12.0 dB');
    await plugin.parameter('EQ Q').set({ plain: 4 });
    await expect(plugin.getByRole('adjustable', { name: 'EQ Q', exact: true })).toHaveValueText('4.000');
  }
}, 120_000);

test('dragging the Lead Drive knob changes the plugin and Reset recalls the matched setting', async () => {
  const plugin = await launchPlugin();
  const dial = plugin.getByRole('adjustable', { name: 'Lead Drive' });
  const matched = await plugin.parameter('Lead Drive').get();
  // The editor and the host show the matched setting alike.
  await expect(dial).toHaveValueText(matched.display!);
  await dial.drag({ deltaY: -300 });
  await expect(plugin.parameter('Lead Drive')).toHaveNormalizedValue(1);
  await plugin.getByRole('button', { name: 'Reset' }).click();
  await expect(dial).toHaveValueText(matched.display!);
  await expect.poll(async () => (await plugin.parameter('Lead Drive').get()).plain).toBeCloseTo(matched.plain);
});

test('the keyboard and independent Cab and Double buttons update the host', async () => {
  const plugin = await launchPlugin();
  const dial = plugin.getByRole('adjustable', { name: 'Lead Drive' });
  const { plain } = await plugin.parameter('Lead Drive').get();
  await dial.press('ArrowUp');
  await expect(dial).toHaveFocus();
  await expect(dial).toHaveValueText((plain + 0.1).toFixed(1));
  await plugin.getByRole('togglebutton', { name: 'Double' }).click();
  await expect(plugin.parameter('Cab')).toHaveNormalizedValue(1);
  await plugin.getByRole('togglebutton', { name: 'Cab' }).click();
  await expect(plugin.parameter('Cab')).toHaveNormalizedValue(0);
  await expect(plugin.parameter('Double')).toHaveNormalizedValue(1);
  await plugin.getByRole('button', { name: 'Reset' }).click();
  await expect(plugin.parameter('Cab')).toHaveNormalizedValue(1);
  await expect(plugin.parameter('Double')).toHaveNormalizedValue(0);
});

test('the amp switches and the EQ and Oversampling selectors reach the host, and Reset recalls them', async () => {
  const plugin = await launchPlugin();
  const titles = ['Lead', 'Lead Fat', 'EQ', 'Oversampling'];
  const defaults = new Map<string, number>();
  for (const title of titles) defaults.set(title, (await plugin.parameter(title).get()).normalized);

  await plugin.getByRole('togglebutton', { name: 'Lead' }).click();
  await expect(plugin.parameter('Lead')).toHaveNormalizedValue(1 - defaults.get('Lead')!);
  await plugin.getByRole('togglebutton', { name: 'Lead Fat' }).click();
  await expect(plugin.parameter('Lead Fat')).toHaveNormalizedValue(1 - defaults.get('Lead Fat')!);
  // Three options each: In / Out / Auto and 4x / 8x / 16x.
  await plugin.getByRole('radio', { name: 'Auto' }).click();
  await expect(plugin.parameter('EQ')).toHaveNormalizedValue(1);
  await plugin.getByRole('radio', { name: '4x' }).click();
  await expect(plugin.parameter('Oversampling')).toHaveNormalizedValue(0);

  await plugin.getByRole('button', { name: 'Reset' }).click();
  for (const title of titles) {
    await expect(plugin.parameter(title)).toHaveNormalizedValue(defaults.get(title)!);
  }
});

test('host automation reaches the editor', async () => {
  const plugin = await launchPlugin();
  await plugin.parameter('Output').set({ plain: -12 });
  await expect(plugin.getByText('-12.0 dB')).toBeVisible();
  await plugin.parameter('EQ 750').set({ plain: 6.4 });
  await expect(plugin.getByRole('adjustable', { name: 'EQ 750' })).toHaveValueText('6.4');
});

test('Gate in the editor and host agree on Off, opening and reset', async () => {
  const plugin = await launchPlugin();
  const dial = plugin.getByRole('adjustable', { name: 'Gate', exact: true });
  const initial = await plugin.parameter('Gate').get();
  expect(initial.plain).toBeCloseTo(-40);
  expect(initial.display).toBe('-40.0 dB');
  await expect(dial).toHaveValueText('-40.0 dB');
  await expect(plugin.getByRole('image', { name: 'Gate closed', exact: true })).toBeVisible();

  // Drag Gate to its minimum (Off) and verify host and editor agree.
  await dial.drag({ deltaY: 300 });
  await expect(plugin.parameter('Gate')).toHaveNormalizedValue(0);
  await expect(dial).toHaveValueText('Off');
  await expect(plugin.getByText('Off', { exact: true })).toBeVisible();
  expect((await plugin.parameter('Gate').get()).display).toBe('Off');
  await expect(plugin.getByRole('image', { name: 'Gate off', exact: true })).toBeVisible();

  // Home returns Gate to default -40.0 dB.
  await dial.press('Home');
  await expect(dial).toHaveValueText('-40.0 dB');
  await expect.poll(async () => (await plugin.parameter('Gate').get()).plain).toBeCloseTo(-40);
  await expect(plugin.getByRole('image', { name: 'Gate closed', exact: true })).toBeVisible();

  // Process a sustained loud signal to light the indicator, then silence to extinguish it.
  const loud = sine(220, { seconds: 0.2, amplitude: 0.5 });
  await plugin.host.process({ inputs: [[loud]] });
  await expect(plugin.getByRole('image', { name: 'Gate open', exact: true })).toBeVisible();

  await plugin.host.process({ frames: 24000 });
  await expect(plugin.getByRole('image', { name: 'Gate closed', exact: true })).toBeVisible();

  // Disable Gate during a loud signal: light shows dark Off state.
  await plugin.host.process({ inputs: [[loud]] });
  await expect(plugin.getByRole('image', { name: 'Gate open', exact: true })).toBeVisible();
  await dial.drag({ deltaY: 300 });
  await expect(dial).toHaveValueText('Off');
  await plugin.host.process({ inputs: [[loud]] });
  await expect(plugin.getByRole('image', { name: 'Gate off', exact: true })).toBeVisible();

  // Reset restores -40.0 dB and Undo restores Off.
  await plugin.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(dial).toHaveValueText('-40.0 dB');
  await expect.poll(async () => (await plugin.parameter('Gate').get()).plain).toBeCloseTo(-40);
  await plugin.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(dial).toHaveValueText('Off');
  await expect(plugin.parameter('Gate')).toHaveNormalizedValue(0);
});

test('the Input page edits the host and follows automation', async () => {
  const plugin = await launchPlugin();
  const inputTab = plugin.getByRole('radio', { name: 'Input', exact: true });
  const ampTab = plugin.getByRole('radio', { name: 'Amp', exact: true });
  await expect(ampTab).toBeChecked();

  await inputTab.click();
  await expect(inputTab).toBeChecked();
  const toggle = plugin.getByRole('togglebutton', { name: 'Input Boost', exact: true });
  const type = plugin.getByRole('combobox', { name: 'Boost Type', exact: true });
  const level = plugin.getByRole('adjustable', { name: 'Boost Level', exact: true });
  await expect(toggle).toBeVisible();
  await expect(type).toHaveValueText('Neutral');
  await expect(level).toHaveValueText('12.0 dB');

  await toggle.click();
  await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(1);

  await type.click();
  await plugin.getByRole('menuitem', { name: 'T808', exact: true }).click();
  await expect(type).toHaveValueText('T808');
  await expect(plugin.parameter('Boost Type')).toHaveNormalizedValue(0.25);

  await level.drag({ deltaY: -120 });
  await expect.poll(async () => (await plugin.parameter('Boost Level').get()).plain).toBeGreaterThan(15);

  // Host automation updates the formatted display on Input, and while hidden on Amp.
  await plugin.parameter('Boost Level').set({ plain: 17.3 });
  await expect(level).toHaveValueText('17.3 dB');

  await level.press('Home');
  await expect(level).toHaveValueText('12.0 dB');
  await expect.poll(async () => (await plugin.parameter('Boost Level').get()).plain).toBeCloseTo(12);

  await ampTab.click();
  await plugin.parameter('Boost Type').set(0.75); // AC Boost
  await plugin.parameter('Boost Level').set({ plain: 8.5 });
  await inputTab.click();
  await expect(type).toHaveValueText('AC Boost');
  await expect(level).toHaveValueText('8.5 dB');

  // Loading Default restores Off / Neutral / 12.0 dB.
  await plugin.getByRole('button', { name: 'Preset menu: Default, modified', exact: true }).click();
  await plugin.getByRole('menuitem', { name: 'Default', exact: true }).click();
  await expect(plugin.parameter('Input Boost')).toHaveNormalizedValue(0);
  await expect(type).toHaveValueText('Neutral');
  await expect(level).toHaveValueText('12.0 dB');
});

test('the Input EQ controls and band handle edit the host and follow automation', async () => {
  const plugin = await launchPlugin();
  const inputTab = plugin.getByRole('radio', { name: 'Input', exact: true });
  const ampTab = plugin.getByRole('radio', { name: 'Amp', exact: true });
  await inputTab.click();
  await expect(inputTab).toBeChecked();

  const toggle = plugin.getByRole('togglebutton', { name: 'Input EQ', exact: true });
  const freq = plugin.getByRole('adjustable', { name: 'EQ Frequency', exact: true });
  const q = plugin.getByRole('adjustable', { name: 'EQ Q', exact: true });
  const gain = plugin.getByRole('adjustable', { name: 'EQ Gain', exact: true });
  const lowCut = plugin.getByRole('adjustable', { name: 'Low Cut', exact: true });
  const highCut = plugin.getByRole('adjustable', { name: 'High Cut', exact: true });
  const definition = plugin.getByRole('adjustable', { name: 'Definition', exact: true });
  const marker = plugin.getByRole('adjustable', { name: 'Input EQ band', exact: true });

  await expect(toggle).toBeVisible();
  await expect(plugin.getByText('Frequency', { exact: true })).toBeVisible();
  await expect(plugin.getByText('Q', { exact: true })).toBeVisible();
  await expect(plugin.getByText('Gain', { exact: true })).toBeVisible();
  await expect(plugin.getByRole('radio', { name: 'Peaking', exact: true })).toBeChecked();
  await expect(q).toHaveValueText('0.707');
  await expect(gain).toHaveValueText('0.0 dB');
  await expect(lowCut).toHaveValueText('Off');
  await expect(highCut).toHaveValueText('Off');
  await expect(definition).toHaveValueText('0.0');
  await expect(plugin.getByRole('image', { name: 'Input EQ response', exact: true })).toBeVisible();
  await expect(marker).toBeVisible();

  // Switch on, pick Low Shelf, and adjust each knob.
  await toggle.click();
  await expect(plugin.parameter('Input EQ')).toHaveNormalizedValue(1);
  await plugin.getByRole('radio', { name: 'Low Shelf', exact: true }).click();
  await expect(plugin.parameter('EQ Type')).toHaveNormalizedValue(0.5);

  await freq.drag({ deltaY: -40 });
  await expect.poll(async () => (await plugin.parameter('EQ Frequency').get()).plain).toBeGreaterThan(1200);
  await q.drag({ deltaY: -60 });
  await expect.poll(async () => (await plugin.parameter('EQ Q').get()).plain).toBeGreaterThan(1);
  await gain.drag({ deltaY: -40 });
  await expect.poll(async () => (await plugin.parameter('EQ Gain').get()).plain).toBeGreaterThan(1);
  await lowCut.drag({ deltaY: -60 });
  await expect.poll(async () => (await plugin.parameter('Low Cut').get()).plain).toBeGreaterThan(30);
  await highCut.drag({ deltaY: 60 });
  await expect.poll(async () => (await plugin.parameter('High Cut').get()).plain).toBeLessThan(18000);
  await definition.drag({ deltaY: -40 });
  await expect.poll(async () => (await plugin.parameter('Definition').get()).plain).toBeGreaterThan(1);

  // Turning Input EQ off preserves all stored settings.
  const storedGain = (await plugin.parameter('EQ Gain').get()).plain;
  await toggle.click();
  await expect(plugin.parameter('Input EQ')).toHaveNormalizedValue(0);
  expect((await plugin.parameter('EQ Gain').get()).plain).toBeCloseTo(storedGain, 1);

  // Drag the band handle diagonally and confirm Frequency and Gain both follow in host and knobs.
  await plugin.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(gain).toHaveValueText('0.0 dB');
  await toggle.click();
  await marker.drag({ deltaX: 55, deltaY: -45 });
  const draggedFreq = (await plugin.parameter('EQ Frequency').get()).plain;
  const draggedGain = (await plugin.parameter('EQ Gain').get()).plain;
  expect(draggedFreq).toBeGreaterThan(1500);
  expect(draggedGain).toBeGreaterThan(2);
  await expect(gain).toHaveValueText((await plugin.parameter('EQ Gain').get()).display!);
  await expect(freq).toHaveValueText((await plugin.parameter('EQ Frequency').get()).display!);

  // Equal horizontal drags from different starting frequencies produce equal frequency ratios (log axis).
  await plugin.parameter('EQ Frequency').set({ plain: 100 });
  await plugin.parameter('EQ Gain').set({ plain: 0 });
  await expect(freq).toHaveValueText('100 Hz');
  await marker.drag({ deltaX: 45, deltaY: 0 });
  const lowRatio = (await plugin.parameter('EQ Frequency').get()).plain / 100;
  expect(lowRatio).toBeGreaterThan(2);
  expect(lowRatio).toBeLessThan(8);

  await plugin.parameter('EQ Frequency').set({ plain: 1000 });
  await expect(freq).toHaveValueText('1000 Hz');
  await marker.drag({ deltaX: 45, deltaY: 0 });
  const highRatio = (await plugin.parameter('EQ Frequency').get()).plain / 1000;
  expect(Math.abs(highRatio - lowRatio) / lowRatio).toBeLessThan(0.05);

  // Host automation updates Input EQ controls, including while hidden on Amp.
  await ampTab.click();
  await plugin.parameter('EQ Type').set(1); // High Shelf
  await plugin.parameter('EQ Frequency').set({ plain: 3200 });
  await plugin.parameter('EQ Q').set({ plain: 4 });
  await plugin.parameter('EQ Gain').set({ plain: -5.5 });
  await plugin.parameter('Low Cut').set({ plain: 20 });
  await plugin.parameter('High Cut').set({ plain: 6500 });
  await plugin.parameter('Definition').set({ plain: -4.2 });
  await inputTab.click();

  await expect(plugin.getByRole('radio', { name: 'High Shelf', exact: true })).toBeChecked();
  await expect(q).toHaveValueText('4.000');
  await expect(gain).toHaveValueText('-5.5 dB');
  await expect(lowCut).toHaveValueText('Off');
  await expect(highCut).toHaveValueText('6500.0 Hz');
  await expect(definition).toHaveValueText('-4.2');
});
