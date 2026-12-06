import { expect, test, type Page } from "@playwright/test";
async function openFixture(page: Page, mode = "Sketch") {
  await page.addInitScript(
    ({ mode }) => {
      history.replaceState({}, "", "/documents/doc/w/workspace/e/element");
      (window as any).fixtureMode = mode;
      (window as any).copied = [];
      (window as any).opened = [];
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => (window as any).copied.push(text),
        },
      });
      window.open = ((url: unknown) =>
        (window as any).opened.push(String(url))) as any;
    },
    { mode },
  );
  const html = await (
    await page.request.get("http://127.0.0.1:4173/tests/fixture/")
  ).text();
  await page.route("**/documents/**", (route) =>
    route.fulfill({ contentType: "text/html", body: html }),
  );
  await page.goto("/tests/fixture/");
  await expect(page.locator("#onshape-extension-host")).toHaveCount(1);
}
async function menu(page: Page) {
  await page.evaluate(() => (window as any).clickExtensionIcon());
  await expect(
    page.getByRole("region", { name: "Onshape Mitigator menu" }),
  ).toBeVisible();
}
async function settings(page: Page) {
  await menu(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
}

test("initial sketch state loads without events; collapse preserves finish/cancel and follows geometry", async ({
  page,
}) => {
  await openFixture(page);
  const collapse = page.getByRole("button", {
    name: "Collapse sketch panel",
    exact: true,
  });
  await expect(collapse).toBeVisible();
  expect(await page.evaluate(() => (window as any).selectionReads)).toBe(0);
  await collapse.click();
  await expect(page.locator("#panel-content")).toBeHidden();
  await page.locator("#finish").click();
  await expect(page.locator("body")).toHaveAttribute("data-finished", "true");
  await page.locator("#cancel").click();
  await expect(page.locator("body")).toHaveAttribute("data-cancelled", "true");
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#feature-dialog")!.style.left =
      "300px";
  });
  await expect(
    page.getByRole("button", { name: "Expand sketch panel", exact: true }),
  ).toHaveCSS("left", "604px");
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#feature-dialog")!.style.left =
      `${innerWidth - 300}px`;
    delete document.body.dataset.cancelled;
  });
  const expand = page.getByRole("button", {
    name: "Expand sketch panel",
    exact: true,
  });
  await expect(expand).toHaveCSS(
    "left",
    `${page.viewportSize()!.width - 330}px`,
  );
  await page.locator("#cancel").click();
  await expect(page.locator("body")).toHaveAttribute("data-cancelled", "true");
  await expect(page.locator("#panel-content")).toBeHidden();
  await page.reload();
  await expect(page.locator("#panel-content")).toBeHidden();
  await page.evaluate(() => (window as any).emitMode("Assembly"));
  await expect(page.locator("#panel-content")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Expand sketch panel", exact: true }),
  ).toHaveCount(0);
  await page.evaluate(() => (window as any).emitMode("Sketch"));
  await expect(page.locator("#panel-content")).toBeHidden();
});

test("tooltips are immediate, bounded, and removed with replaced menus", async ({
  page,
}) => {
  await openFixture(page);
  await page.locator('[icon="extrude-button"]').hover();
  const tooltip = page.locator("#mitigator-tooltip");
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText("Extrude");
  const box = await tooltip.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(8);
  await page.locator('[icon="unknown"]').hover();
  await expect(tooltip).toBeHidden();
  await page.locator('[icon="extrude-button"]').hover();
  await page.evaluate(() =>
    document.querySelector(".os-mini-toolbar-panel")!.remove(),
  );
  await expect(tooltip).toBeHidden();
  await page.evaluate(() => {
    const panel = document.createElement("div");
    panel.className = "os-mini-toolbar-panel";
    panel.innerHTML =
      '<button class="os-tool-item" icon="extrude-button">new</button>';
    document.body.append(panel);
  });
  await page.locator('[icon="extrude-button"]').hover();
  await expect(tooltip).toHaveText("Extrude");
  await page.evaluate(() => {
    (window as any).emitMode("Part Studio");
    const panel = document.querySelector(".os-mini-toolbar-panel")!;
    panel.innerHTML = `
      <div
        class="tool"
        command-id="extrude"
        data-bs-original-title="Extrude (shift+e)"
      >
        <svg><use href="#svg-icon-extrude-button"></use></svg>
      </div>
    `;
  });
  await page.locator('.tool[command-id="extrude"]').hover();
  await expect(tooltip).toHaveText("Extrude (shift+e)");
});

test("shortcut tooltips survive page overlay cleanup when entering a sketch", async ({
  page,
}) => {
  await openFixture(page, "Part Studio");
  const tooltip = page.locator("#mitigator-tooltip");
  await page.locator('[icon="extrude-button"]').hover();
  await expect(tooltip).toHaveText("Extrude");

  await page.evaluate(() => {
    (window as any).emitMode("Sketch");
    document.querySelector("body > #mitigator-tooltip")?.remove();
    document.querySelector(".os-mini-toolbar-panel")!.innerHTML =
      '<button class="os-tool-item" icon="sketch-line-segment-button">Line</button>';
  });

  await page.locator('[icon="sketch-line-segment-button"]').hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText("Line");
});

test("menu toggles with shortcut and icon; variables shortcut ignores typing and repeat", async ({
  page,
}) => {
  await openFixture(page);
  await page.keyboard.press("Alt+m");
  await expect(
    page.getByRole("region", { name: "Onshape Mitigator menu" }),
  ).toBeVisible();
  await page.keyboard.press("Alt+m");
  await expect(
    page.getByRole("region", { name: "Onshape Mitigator menu" }),
  ).toHaveCount(0);
  await page.getByRole("textbox", { name: "Native filter" }).focus();
  await page.keyboard.press("Alt+v");
  await expect(page.locator("body")).not.toHaveAttribute("data-variables");
  await page.locator("h1").click();
  await page.evaluate(() =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "v", altKey: true, repeat: true }),
    ),
  );
  await expect(page.locator("body")).not.toHaveAttribute("data-variables");
  await page.keyboard.press("Alt+v");
  await expect(page.locator("body")).toHaveAttribute("data-variables", "true");
});

test("native sketch menu hides dimensions, persists the choice, and handles new dimensions", async ({
  page,
}) => {
  await openFixture(page);
  const hideDimensions = page.getByRole("checkbox", {
    name: "Hide dimensions",
    exact: true,
  });
  const hideDimensionsLabel = page.locator("#mitigator-hide-dimensions");
  const firstSketchDimensions = page.locator(
    ".sketch-dimension:not(#second-sketch-dimension)",
  );
  const secondSketchDimension = page.locator("#second-sketch-dimension");
  await expect(hideDimensionsLabel).toBeVisible();
  await expect(page.locator("#show-constraints").locator("..").locator(":scope + div")).toHaveAttribute(
    "id",
    "mitigator-sketch-dimensions",
  );
  await expect(hideDimensions).not.toBeChecked();
  await expect(secondSketchDimension).toBeHidden();
  await hideDimensionsLabel.click();
  await expect(firstSketchDimensions.first()).toBeHidden();
  await expect(firstSketchDimensions.last()).toBeHidden();
  expect(await page.evaluate(() => (window as any).addDimension())).toBe(true);
  expect(await page.evaluate(() => (window as any).showDimensions())).toBe(
    false,
  );
  await expect(firstSketchDimensions.last()).toBeHidden();
  await page.reload();
  await expect(firstSketchDimensions.first()).toBeHidden();
  await expect(firstSketchDimensions.last()).toBeHidden();
  await expect(hideDimensions).toBeChecked();
  await page.keyboard.press("Alt+Shift+d");
  await expect(hideDimensions).not.toBeChecked();
  await expect(firstSketchDimensions.first()).toBeVisible();
  await expect(secondSketchDimension).toBeHidden();
  await page.keyboard.press("Alt+Shift+d");
  await expect(hideDimensions).toBeChecked();
  await page.evaluate(() => (window as any).editSecondSketch());
  await expect(secondSketchDimension).toBeHidden();
  await page.keyboard.press("Alt+Shift+d");
  await expect(secondSketchDimension).toBeVisible();
  await expect(firstSketchDimensions.first()).toBeHidden();
  await page.evaluate(() => (window as any).emitMode("Assembly"));
  await expect(hideDimensions).toHaveCount(0);
});

test("fallback menu stays at the upper-right edge and fits a small viewport", async ({ page }) => {
  await openFixture(page);
  await page.keyboard.press("Alt+m");
  const menu = page.getByRole("region", { name: "Onshape Mitigator menu" });
  await expect(menu).toBeVisible();
  for (const viewport of [{ width: 1280, height: 720 }, { width: 220, height: 200 }]) {
    await page.setViewportSize(viewport);
    const box = await menu.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y).toBe(8);
    expect(box!.x + box!.width).toBeCloseTo(viewport.width - 8);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height - 8);
  }
  await menu.getByRole("button", { name: "Hide menu", exact: true }).click();
  await expect(menu).toHaveCount(0);
});

test("settings fit a narrow viewport and can be closed after scrolling", async ({ page }) => {
  await openFixture(page);
  await settings(page);
  const dialog = page.getByRole("dialog", { name: "Onshape Mitigator settings" });
  for (const viewport of [{ width: 540, height: 400 }, { width: 320, height: 480 }, { width: 220, height: 200 }]) {
    await page.setViewportSize(viewport);
    const { frame, scroller, clientWidth, scrollWidth, clientHeight, scrollHeight } = await dialog.evaluate((element) => ({
      frame: element.parentElement!.getBoundingClientRect().toJSON(),
      scroller: element.getBoundingClientRect().toJSON(),
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }));
    expect(frame.left).toBeGreaterThanOrEqual(16);
    expect(frame.top).toBeGreaterThanOrEqual(16);
    expect(frame.right).toBeLessThanOrEqual(viewport.width - 16);
    expect(frame.bottom).toBeLessThanOrEqual(viewport.height - 16);
    expect(scroller.top).toBeGreaterThanOrEqual(frame.top + 8);
    expect(scroller.right).toBeLessThanOrEqual(frame.right - 8);
    expect(scroller.bottom).toBeLessThanOrEqual(frame.bottom - 8);
    expect(scrollWidth).toBe(clientWidth);
    expect(scrollHeight).toBeGreaterThan(clientHeight);
  }
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("shortcut recording rejects duplicates, cancels with Escape, and saves immediately", async ({
  page,
}) => {
  await openFixture(page);
  await settings(page);
  await expect(
    page.getByRole("textbox", {
      name: "Toggle sketch dimensions",
      exact: true,
    }),
  ).toHaveValue("Alt+Shift+D");
  const binding = page.getByRole("textbox", {
    name: "Toggle variables table",
    exact: true,
  });
  const bindingLabel = binding.locator("..");
  await expect(bindingLabel).toHaveAttribute("tabindex", "0");
  await expect(binding).toHaveAttribute("tabindex", "-1");
  await bindingLabel.focus();
  await page.keyboard.press("Enter");
  await expect(binding).toHaveValue("Press shortcut…");
  await page.keyboard.press("Escape");
  await expect(binding).toHaveValue("Alt+V");
  await binding.click();
  await page.keyboard.press("Alt+m");
  await expect(page.getByRole("alert")).toContainText("Already assigned");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(binding).toHaveValue("Alt+V");
  await expect(page.locator("body")).not.toHaveAttribute("data-cancelled");
  await page.keyboard.press("Control+Shift+y");
  await expect(binding).toHaveValue("Alt+V");
  await binding.click();
  await page.keyboard.press("Control+Shift+y");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(binding).toHaveValue("Ctrl+Shift+Y");
  await binding.click();
  await page.keyboard.press("Backspace");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.reload();
  await settings(page);
  await expect(binding).toHaveValue("Unbound");
});

test("alt+numpad views use spatial defaults and persist custom mappings", async ({
  page,
}) => {
  await openFixture(page, "Part Studio");
  await page.keyboard.press("Alt+Numpad8");
  await expect(page.locator("body")).toHaveAttribute(
    "data-view-command",
    "topView",
  );
  await page.keyboard.press("Alt+Numpad5");
  await expect(page.locator("body")).toHaveAttribute(
    "data-view-command",
    "isometricView",
  );
  await page.evaluate(() => delete document.body.dataset.viewCommand);
  await page.keyboard.press("Alt+Numpad7");
  await expect(page.locator("body")).not.toHaveAttribute("data-view-command");

  await settings(page);
  await page
    .getByRole("combobox", { name: "Alt+Numpad 7 view", exact: true })
    .selectOption("front");
  await page
    .getByRole("combobox", { name: "Alt+Numpad 8 view", exact: true })
    .selectOption("");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem("extension:numpadViewMappings") ?? "{}",
          ).Numpad7,
      ),
    )
    .toBe("front");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.locator("h1").click();
  await page.keyboard.press("Alt+Numpad7");
  await expect(page.locator("body")).toHaveAttribute(
    "data-view-command",
    "frontView",
  );
  await page.evaluate(() => delete document.body.dataset.viewCommand);
  await page.keyboard.press("Alt+Numpad8");
  await expect(page.locator("body")).not.toHaveAttribute("data-view-command");

  await page.reload();
  await page.keyboard.press("Alt+Numpad7");
  await expect(page.locator("body")).toHaveAttribute(
    "data-view-command",
    "frontView",
  );
  await page.evaluate(() => {
    delete document.body.dataset.viewCommand;
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Home",
        code: "Numpad7",
        altKey: true,
        bubbles: true,
      }),
    );
  });
  await expect(page.locator("body")).toHaveAttribute(
    "data-view-command",
    "frontView",
  );
});

test("settings text editing stays local and Escape does not cancel native dialogs", async ({
  page,
}) => {
  await openFixture(page);
  await settings(page);
  const url = page.getByRole("textbox", { name: "Chatbot URL" });
  await url.fill("");
  await url.pressSequentially("https://example.com/");
  expect(await page.evaluate(() => (window as any).nativeKeys)).not.toContain(
    "s",
  );
  await url.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("body")).not.toHaveAttribute("data-cancelled");
});

test("copy shares sketch context only on request and honors chatbot preferences", async ({
  page,
}) => {
  await openFixture(page);
  await expect(
    page.getByRole("button", { name: "Collapse sketch panel", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => (window as any).selectionReads)).toBe(0);
  await menu(page);
  await page
    .getByRole("button", { name: "Copy topology context", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => (window as any).copied.length))
    .toBe(1);
  const copied = await page.evaluate(() => (window as any).copied[0]);
  const nativeJson =
    copied.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? "";
  expect(copied).toMatch(/^# Onshape Sketch Context/);
  expect(copied).toContain("Sketch 1");
  expect(copied).toContain("sketch-1");
  expect(copied).toContain("entity-1");
  expect(copied).toContain("COINCIDENT");
  expect(copied).toContain("Sketch entity sentinel");
  expect(copied).toContain("## Native data compaction");
  expect(copied).toContain("Numeric `type`");
  expect(copied).toContain("`hasOffsetDataN`");
  expect(nativeJson).not.toContain("hasOffsetData1");
  expect(nativeJson).not.toContain("offsetOrientation1");
  expect(nativeJson).not.toContain("offsetDistance1");
  expect(nativeJson).not.toContain("hasPierceParameter");
  expect(nativeJson).not.toContain("pierceParameter");
  expect(nativeJson).not.toContain('"parameterId": "sketchPlane"');
  expect(nativeJson).toContain('"parameterId":"localFirst"');
  expect(nativeJson).not.toMatch(/^\s*"type": \d+/m);
  expect(copied).toContain("Document ID: doc");
  expect(copied).toContain("Workspace mode: Sketch");
  expect(copied).not.toContain("Top face");
  expect(copied).not.toContain("DO NOT COPY Extrude");
  expect(copied).not.toContain("DO_NOT_COPY_VARIABLE");
  expect(copied).not.toContain("## Feature list");
  expect(copied).not.toContain("## Variables");
  expect(copied).not.toContain("### Native variable definitions");
  await expect
    .poll(() => page.evaluate(() => (window as any).opened.length))
    .toBe(1);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page
    .getByRole("checkbox", { name: "Open chatbot after copying" })
    .uncheck();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("button", { name: "Copy topology context", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => (window as any).copied.length))
    .toBe(2);
  expect(await page.evaluate(() => (window as any).opened.length)).toBe(1);
});

test("document topology copies describe feature inputs and outputs without dangling ids", async ({
  page,
}) => {
  await openFixture(page, "Part Studio");
  await menu(page);
  await page
    .getByRole("button", { name: "Copy topology context", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => (window as any).copied.length))
    .toBe(1);
  const copied = await page.evaluate(() => (window as any).copied[0]);
  expect(copied).toMatch(/^# Onshape Topology Context/);
  expect(copied).toContain("rollbackBarIndex");
  expect(copied).toContain('"entities": ["JGC"]');
  expect(copied).toContain('"id":"JGC"');
  expect(copied).toContain('"id":"JGB"');
  expect(copied).toContain('"id":"JHC"');
  expect(copied).toContain('"id":"JHB"');
  expect(copied).toContain('"surfaceType":"CYLINDER"');
  expect(copied).toContain('"origin":[0,0,0]');
  expect(copied).toContain('"edges":["JGB"]');
  expect(copied).toContain("underlying face surface");
  expect(copied).not.toContain("COINCIDENT");
  expect(copied).not.toContain("BTMSketchCurve");
  expect(copied).toMatch(/"affectedInputs": \{[\s\S]*?"entities": \[\n/);
  expect(copied).toContain('"resultingNeighborhood"');
  expect(copied).toContain('"unmatchedTopology"');
  expect(copied).not.toContain('"beforeFeature"');
  expect(copied).not.toContain('"afterFeature"');
  const jsonBlocks = Array.from(
    copied.matchAll(/```json\n([\s\S]*?)\n```/g),
    (match: RegExpMatchArray) => JSON.parse(match[1]),
  );
  expect(jsonBlocks[0].variables).toContainEqual({
    kind: "Quantity", name: "DOCUMENT_QUANTITY_SENTINEL", expression: "10 mm",
  });
  const extrude = jsonBlocks[1].find((row: { feature: { featureId: string } }) => row.feature.featureId === "extrude-1");
  expect(extrude.feature.parameters).toEqual({ depth: "25 mm" });
  expect(extrude.inputRoles).toEqual({ entities: ["JGC"] });
  expect(JSON.stringify(extrude.feature)).not.toContain('"typeName"');
  expect(JSON.stringify(extrude.feature)).not.toContain('"message"');
  expect(await page.evaluate(() => (window as any).featureScriptReads)).toBe(3);
});

test("detailed document copies translate native wrappers into semantic JSON", async ({
  page,
}) => {
  await openFixture(page, "Part Studio");
  await menu(page);
  await page
    .getByRole("button", { name: "Copy native feature data", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => (window as any).copied.length))
    .toBe(1);
  const copied = await page.evaluate(() => (window as any).copied[0]);
  const nativeJsonBlocks = Array.from(
    copied.matchAll(/```json\n([\s\S]*?)\n```/g),
    (match) => match[1],
  );
  const nativeFeatures = nativeJsonBlocks[0] ?? "";
  const nativeVariables = nativeJsonBlocks[1] ?? "";
  expect(copied).toMatch(/^# Onshape Detailed Context/);
  expect(copied).toContain("## Detailed JSON translation");
  expect(copied).toContain(
    "The definitions below are translated semantic JSON",
  );
  expect(copied).toContain("## Reconstruction data");
  expect(copied).toContain("DO NOT COPY Extrude");
  expect(copied).toContain("DO_NOT_COPY_VARIABLE");
  expect(copied).toContain("## Feature list");
  expect(copied).toContain("## Variables");
  expect(copied).toContain("### Translated variable definitions");
  expect(nativeFeatures).not.toMatch(/^\s*"type": \d+/m);
  expect(nativeFeatures).not.toContain('"parameterId": "sketchPlane"');
  expect(nativeFeatures).not.toContain("hasOffsetData1");
  expect(nativeFeatures).not.toContain("hasPierceParameter");
  expect(nativeFeatures).toContain('"localFirst":"entity-1"');
  expect(nativeFeatures).not.toContain('"typeName"');
  expect(JSON.stringify(JSON.parse(nativeFeatures).features)).not.toContain('"message"');
  expect(nativeVariables).toContain("DOCUMENT_QUANTITY_SENTINEL");
  expect(nativeVariables).toContain('"expression":"10 mm"');
  expect(nativeVariables).not.toMatch(/^\s*"type": \d+/m);
  expect(nativeVariables).not.toContain('"units"');
  expect(nativeVariables).not.toContain('"value": 0');
  expect(nativeVariables).not.toContain('"isInteger"');
  expect(nativeFeatures).toContain('"QueryList":"JGC"');
  expect(JSON.parse(nativeFeatures).features[1].parameters).toEqual({
    entities: { QueryList: "JGC" },
    depth: "25 mm",
  });
  expect(nativeFeatures).toMatch(/"features": \[\n/);
  expect(nativeVariables).toMatch(/"variables": \[\n/);
  expect(await page.evaluate(() => (window as any).featureScriptReads)).toBe(0);
});

test("detailed sketch copying translates constraints and ordinary copying keeps its schema", async ({ page }) => {
  await openFixture(page);
  await menu(page);
  await page.getByRole("button", { name: "Copy native feature data", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).copied.length)).toBe(1);
  const detailed = await page.evaluate(() => (window as any).copied[0]);
  const json = detailed.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? "null";
  expect(detailed).toContain("## Detailed JSON translation");
  expect(detailed).toContain("## Translated sketch definition");
  expect(JSON.parse(json)).toMatchObject({
    featureId: "sketch-1",
    constraints: [{ constraintType: "COINCIDENT", parameters: { localFirst: "entity-1" } }],
  });
  expect(JSON.parse(json)).not.toHaveProperty("parameters");
  expect(json).not.toContain('"typeName"');
  expect(json).not.toContain('"message"');
  await page.getByRole("button", { name: "Copy topology context", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).copied.length)).toBe(2);
  const ordinary = await page.evaluate(() => (window as any).copied[1]);
  expect(ordinary).toContain("## Native data compaction");
  expect(ordinary).toContain('"parameterId":"localFirst"');
  expect(await page.evaluate(() => (window as any).featureScriptReads)).toBe(0);
});

test("sketch copying uses geometry from the open osx editor", async ({ page }) => {
  await openFixture(page);
  await page.locator("#feature-dialog os-parameter-list-view").evaluate((node) => {
    node.replaceWith(document.createElement("osx-parameter-list-view"));
  });
  await page.evaluate(() => {
    (window as any).fixtureLiveSketch.entities = [{
      entityId: "fresh-entity",
      getMessageName: () => "bsedit.GBTMSketchCurveSegment",
    }];
    (window as any).fixtureLiveSketch.constraints = [];
  });

  await menu(page);
  await page.getByRole("button", { name: "Copy topology context", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).copied.length)).toBe(1);
  const copied = await page.evaluate(() => (window as any).copied[0]);
  const json = copied.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? "null";
  expect(json).toContain("fresh-entity");
  expect(json).not.toContain("entity-1");

  await page.evaluate(() => {
    (window as any).fixtureLiveSketch.entities = [{
      entityId: "newest-entity",
      getMessageName: () => "bsedit.GBTMSketchCurveSegment",
    }];
  });
  await page.getByRole("button", { name: "Copy topology context", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).copied.length)).toBe(2);
  const updated = await page.evaluate(() => (window as any).copied[1]);
  const updatedJson = updated.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? "null";
  expect(updatedJson).toContain("newest-entity");
  expect(updatedJson).not.toContain("fresh-entity");
});

test("sketch copying reports unavailable when the live editor cannot be read", async ({ page }) => {
  await openFixture(page);
  await page.locator("#feature-dialog os-parameter-list-view").evaluate((node) => node.remove());
  await menu(page);
  await page.getByRole("button", { name: "Copy topology context", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).copied.length)).toBe(1);
  const copied = await page.evaluate(() => (window as any).copied[0]);
  await expect(page.getByRole("alert")).toHaveText(
    "Partial context copied. Could not retrieve the active sketch definition.",
  );
  expect(await page.evaluate(() => (window as any).opened.length)).toBe(0);
  expect(copied).toContain("Active sketch definition unavailable.");
  expect(copied).not.toContain("COINCIDENT");
});

test("sketch copying fails closed when the active row cannot be matched", async ({
  page,
}) => {
  await openFixture(page);
  await page.evaluate(() => {
    document
      .querySelector("#feature-list .edited")
      ?.setAttribute("feature-id", "missing-sketch");
  });
  await menu(page);
  await page
    .getByRole("button", { name: "Copy topology context", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => (window as any).copied.length))
    .toBe(1);
  const copied = await page.evaluate(() => (window as any).copied[0]);
  expect(copied).toMatch(/^# Onshape Sketch Context/);
  expect(copied).toContain("Active sketch definition unavailable");
  expect(copied).toContain("Sketch entity sentinel");
  expect(copied).not.toContain("DO NOT COPY Extrude");
  expect(copied).not.toContain("DO_NOT_COPY_VARIABLE");
  expect(copied).not.toContain("COINCIDENT");
});

test("clipboard failure reports error and does not open chatbot", async ({
  page,
}) => {
  await openFixture(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          throw new Error("denied");
        },
      },
    });
    document.execCommand = () => false;
  });
  await menu(page);
  await page
    .getByRole("button", { name: "Copy topology context", exact: true })
    .click();
  await expect(
    page.getByText("Could not copy topology context", { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => (window as any).opened.length)).toBe(0);
});

test("DOM features and partial context survive missing services and document navigation", async ({
  page,
}) => {
  await openFixture(page, "Part Studio");
  await page.evaluate(() => {
    (window as any).services = undefined;
  });
  await page.locator('[icon="extrude-button"]').hover();
  await expect(page.locator("#mitigator-tooltip")).toHaveText("Extrude");
  await menu(page);
  await page
    .getByRole("button", { name: "Copy topology context", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => (window as any).copied.length))
    .toBe(1);
  expect(await page.evaluate(() => (window as any).copied[0])).toContain(
    "selection data may be unavailable",
  );
  await page.evaluate(() =>
    history.pushState({}, "", "/documents/other/v/version/e/assembly"),
  );
  await page
    .getByRole("button", { name: "Copy topology context", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => (window as any).copied.length))
    .toBe(2);
  expect(await page.evaluate(() => (window as any).copied[1])).toContain(
    "Document ID: other",
  );
  await page.evaluate(() => history.pushState({}, "", "/home"));
  await expect(
    page.getByRole("button", { name: "Copy topology context", exact: true }),
  ).toBeDisabled();
  await expect(page.locator("#mitigator-tooltip")).toHaveCount(0);
});
