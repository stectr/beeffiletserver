const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");

let playwrightPath;
try {
  playwrightPath = require.resolve("playwright");
} catch (error) {
  if (error.code !== "MODULE_NOT_FOUND") throw error;
}
const playwright = playwrightPath && require(playwrightPath);

test("chord sheet browser behavior", { skip: !playwright && "Playwright is not installed" }, async (t) => {
  const root = path.join(__dirname, "..");
  const server = http.createServer(async (req, res) => {
    const file = req.url === "/chords.html" ? (process.env.CHORDS_TEST_HTML || "chords.html") :
      req.url === "/It%20Is%20Well%20With%20My%20Soul%20(C).chords.json" ?
        "It Is Well With My Soul (C).chords.json" : null;
    if (!file) { res.writeHead(404).end(); return; }
    try { res.end(await fs.readFile(path.isAbsolute(file) ? file : path.join(root, file))); }
    catch (error) { res.writeHead(500).end(error.message); }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const browser = await playwright[process.env.CHORDS_BROWSER || "chromium"].launch({
    headless: true, executablePath: process.env.CHORDS_BROWSER_EXECUTABLE || undefined
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.printSnapshots = [];
    window.printTitles = [];
    window.print = () => {
      window.printTitles.push(document.title);
      window.printSnapshots.push([...document.querySelectorAll(".print-page")].map((page) =>
        [...page.querySelectorAll(".print-text")].map((text) => text.textContent)));
    };
    if (!localStorage.getItem("worship-notes-sheet-v1")) localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "First (C)\nAlpha\n\f\nSecond (G)\nBravo",
      chords: { 10: "C", 29: "G" }, pauses: {}, extras: {}
    }));
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
  try {
    await page.waitForFunction(() => document.querySelectorAll("#paperStack > .paper-page").length === 2, null, { timeout: 5000 });
  } catch (error) {
    const layout = await page.locator("#lyrics").evaluate((el) => ({
      width: el.scrollWidth, rect: el.getBoundingClientRect().toJSON(),
      rows: [...el.children].map((row) => ({ name: row.className, rect: row.getBoundingClientRect().toJSON() }))
    }));
    throw new Error(`Sheet pages did not appear: ${JSON.stringify(errors)}; layout=${JSON.stringify(layout)}`, { cause: error });
  }

  await t.test("WebKit browsers are blocked without blocking Chromium or losing saved sheets", async (t) => {
    const cases = [
      { agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15", blocked: true },
      { agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36", blocked: false },
      { agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0", blocked: false },
      { agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:130.0) Gecko/20100101 Firefox/130.0", blocked: false }
    ];
    const saved = { text: "Saved (C)\nHello", chords: {}, pauses: {}, extras: {} };
    for (const { agent, blocked } of cases) {
      const browserPage = await browser.newPage({ userAgent: agent });
      t.after(() => browserPage.close());
      await browserPage.addInitScript((sheet) => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify(sheet)), saved);
      await browserPage.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
      assert.equal(await browserPage.locator(".browser-notice").isVisible(), blocked, agent);
      assert.equal(await browserPage.locator("main").isVisible(), !blocked, agent);
      assert.deepEqual(await browserPage.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1"))), saved);
      if (blocked) {
        assert.equal(await browserPage.locator("#lyrics .lyric-line").count(), 0);
        assert.equal((await browserPage.locator(".browser-notice").textContent()).trim(),
          "Sorry, this browser isn't supported. Safari has a bug that I can't figure out yet.");
        assert.equal(await browserPage.locator(".browser-notice button").count(), 0);
      }
    }
    const mobile = await browser.newPage({
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1"
    });
    t.after(() => mobile.close());
    await mobile.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    assert.equal(await mobile.locator(".mobile-notice").isVisible(), true);
    assert.equal(await mobile.locator(".browser-notice").isVisible(), false);
  });

  await t.test("toolbar actions and song options stay accessible", async (t) => {
    const detail = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "First (C)\nAlpha", chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    for (const name of ["Import Json", "Export Json", "Clear Sheet", "Library", "Print / PDF"]) {
      assert.equal(await detail.getByRole("button", { name }).isVisible(), true);
    }

    const options = detail.locator("#songList .song-options").first();
    assert.equal(await options.locator('[data-action="song-save"]').isVisible(), false);
    await options.locator("summary").click();
    await options.locator('[data-action="song-save"]').waitFor({ state: "visible" });
    await detail.locator('#lyrics .word .lyric-input').first().fill("Updated");
    await detail.waitForFunction(() => document.querySelector("#songList .song-options")?.open &&
      document.querySelector("#printPages")?.textContent.includes("Updated"));
    assert.equal(await options.locator('[data-action="song-save"]').isVisible(), true);
  });

  await t.test("Windows 95 theme persists without changing sheet or print content", async (t) => {
    const detail = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => detail.close());
    await detail.addInitScript(() => {
      if (!localStorage.getItem("worship-notes-sheet-v1")) localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
        text: "First (C)\nAlpha\nSecond (G)\nBravo", chords: {}, pauses: {}, extras: {}
      }));
    });
    await detail.route("**/api/chords/songs", (route) => route.fulfill({ json: { songs: [] } }));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 2);
    const toggle = detail.getByRole("button", { name: "Windows 95" });
    const saved = await detail.evaluate(() => localStorage.getItem("worship-notes-sheet-v1"));
    const paper = await detail.locator("#paperStack > .paper-page").first().boundingBox();
    const printed = await detail.locator("#printPages").textContent();
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
    await detail.reload();
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    await detail.reload();
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    assert.equal(await detail.locator(".app-header .classic-icon:visible").count(), 0);
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
    assert.equal(await detail.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor), "rgb(0, 128, 128)");
    const buttonStyle = (button) => {
      const style = getComputedStyle(button);
      return [style.backgroundColor, style.color, style.borderTopColor, style.borderBottomColor, style.boxShadow];
    };
    assert.deepEqual(await detail.locator("#printSheet").evaluate(buttonStyle),
      await detail.locator("#importSheet").evaluate(buttonStyle));
    const pressed = await toggle.evaluate(buttonStyle);
    assert.equal(pressed[2], "rgb(64, 64, 64)");
    assert.equal(pressed[3], "rgb(255, 255, 255)");
    assert.notDeepEqual(pressed, await detail.locator("#importSheet").evaluate(buttonStyle));
    const alignment = await detail.locator(".app-header button").evaluateAll((buttons) => buttons.map((button) => {
      const icon = button.querySelector(".classic-icon").getBoundingClientRect();
      const label = button.querySelector("span").getBoundingClientRect();
      const box = button.getBoundingClientRect();
      return { id: button.id, size: [icon.width, icon.height],
        labelOffset: icon.top + icon.height / 2 - label.top - label.height / 2,
        buttonOffset: icon.top + icon.height / 2 - box.top - box.height / 2 };
    }));
    for (const { id, size, labelOffset, buttonOffset } of alignment) {
      assert.deepEqual(size, [16, 16], id);
      assert.ok(Math.abs(labelOffset) < 0.6 && Math.abs(buttonOffset) < 0.6,
        `${id}: icon offsets ${labelOffset}, ${buttonOffset}`);
    }
    assert.deepEqual(await detail.locator("#paperStack > .paper-page").first().evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }), { width: paper.width, height: paper.height });
    assert.equal(await detail.evaluate(() => localStorage.getItem("worship-notes-sheet-v1")), saved);
    assert.equal(await detail.locator("#printPages").textContent(), printed);
    await detail.getByRole("button", { name: "Library" }).click();
    assert.equal(await detail.locator("#songLibrary").evaluate((element) => getComputedStyle(element).backgroundColor), "rgb(192, 192, 192)");
    await detail.getByRole("button", { name: "Close library" }).click();
    await detail.reload();
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
    assert.deepEqual(await toggle.evaluate(buttonStyle), pressed);
    await detail.emulateMedia({ media: "print" });
    assert.equal(await detail.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor), "rgb(255, 255, 255)");
    await detail.emulateMedia({ media: "screen" });
    await detail.locator("#songList .song-card").nth(1).locator(".song-title")
      .dragTo(detail.locator("#songList .song-card").nth(0).locator(".song-title"));
    await detail.waitForFunction(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text.startsWith("Second (G)"));
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    await detail.reload();
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    assert.notEqual(await detail.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor), "rgb(0, 128, 128)");
  });

  await t.test("classic taskbar appears at the page bottom and its shortcuts work", async (t) => {
    const detail = await browser.newPage({ viewport: { width: 1280, height: 700 } });
    t.after(() => detail.close());
    await detail.addInitScript(() => {
      localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
        text: "First (C)\nAlpha\nSecond (G)\nBravo", chords: {}, pauses: {}, extras: {}
      }));
      window.printCount = 0;
      window.print = () => { window.printCount++; };
    });
    await detail.route("**/api/chords/songs", (route) => route.fulfill({ json: { songs: [] } }));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    const bar = detail.locator(".classic-taskbar"), start = detail.locator("#taskbarStart");
    const initial = await bar.boundingBox();
    assert.ok(initial.y >= 700);
    await detail.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await detail.waitForFunction(() => {
      const rect = document.querySelector(".classic-taskbar").getBoundingClientRect();
      return window.scrollY > 0 && Math.abs(rect.bottom - window.innerHeight) < 1;
    });
    assert.ok(await detail.locator("#taskbarClock").getAttribute("datetime"));
    assert.equal(await start.locator(".taskbar-mark").isVisible(), true);
    await start.locator("summary").click();
    assert.equal(await start.evaluate((element) => element.open), true);
    await detail.locator(".taskbar-app").click();
    assert.equal(await start.evaluate((element) => element.open), false);
    await start.locator("summary").click();
    await detail.keyboard.press("Escape");
    assert.equal(await start.evaluate((element) => element.open), false);
    await start.locator("summary").click();
    await detail.getByRole("button", { name: "Song library", exact: true }).click();
    assert.equal(await detail.locator("#songLibrary").isVisible(), true);
    await detail.getByRole("button", { name: "Close library" }).click();
    await start.locator("summary").click();
    await detail.locator("#taskbarPrint").click();
    assert.equal(await detail.evaluate(() => window.printCount), 1);
    await detail.emulateMedia({ media: "print" });
    assert.equal(await bar.isVisible(), false);
    await detail.emulateMedia({ media: "screen" });
    await detail.getByRole("button", { name: "Windows 95" }).click();
    assert.equal(await bar.isVisible(), false);
    const favicon = await detail.evaluate(async () => {
      const image = new Image();
      image.src = document.querySelector('link[rel="icon"]').href;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 32;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0, 32, 32);
      const pixels = context.getImageData(0, 0, 32, 32).data;
      const colors = new Set();
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3]) colors.add(`${pixels[i]},${pixels[i + 1]},${pixels[i + 2]}`);
      }
      return [...colors];
    });
    for (const color of ["255,0,0", "0,0,255", "255,255,0"]) assert.ok(favicon.includes(color));
  });

  await t.test("song menus close on outside clicks and when another menu opens", async (t) => {
    const detail = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "First (C)\nAlpha\nSecond (G)\nBravo", chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    const options = detail.locator("#songList .song-options");
    await options.nth(0).locator("summary").click();
    assert.equal(await options.nth(0).evaluate((element) => element.open), true);
    await options.nth(1).locator("summary").click();
    assert.equal(await options.nth(0).evaluate((element) => element.open), false);
    assert.equal(await options.nth(1).evaluate((element) => element.open), true);
    await detail.locator(".brand h1").click();
    assert.equal(await options.nth(1).evaluate((element) => element.open), false);
    await options.nth(0).locator("summary").click();
    await detail.locator("#lyrics .word .lyric-input").first().click();
    assert.equal(await options.nth(0).evaluate((element) => element.open), false);
  });

  await t.test("song menus remain visible and usable outside the sidebar", async (t) => {
    for (const classic of [false, true]) {
      const detail = await browser.newPage({ viewport: { width: 1280, height: 350 } });
      t.after(() => detail.close());
      await detail.addInitScript((enabled) => {
        localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
          text: Array.from({ length: 8 }, (_, index) => `Song ${index} (C)\nLyrics`).join("\n"),
          chords: {}, pauses: {}, extras: {}
        }));
        localStorage.setItem("chords-theme-v1", enabled ? "windows-95" : "modern");
      }, classic);
      await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
      await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 8);
      const sidebar = detail.locator("#pageSidebar");
      await sidebar.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      const options = detail.locator("#songList .song-options").last();
      await options.evaluate((element) => {
        window.menuOpeningVisibility = [];
        new MutationObserver(() => {
          if (element.open) window.menuOpeningVisibility.push(getComputedStyle(element.querySelector(".song-actions")).visibility);
        }).observe(element, { attributes: true, attributeFilter: ["open"] });
      });
      await options.locator("summary").click();
      const menu = options.locator(".song-actions"), clear = options.getByRole("button", { name: "Clear Song 7 (C)" });
      await detail.waitForFunction(() => document.querySelector(".song-options[open] .song-actions")?.style.left !== "");
      const geometry = await clear.evaluate((button) => {
        const rect = button.getBoundingClientRect(), hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return { top: rect.top, bottom: rect.bottom, height: window.innerHeight, clickable: hit === button || button.contains(hit) };
      });
      assert.ok(geometry.top >= 0 && geometry.bottom <= geometry.height && geometry.clickable, JSON.stringify(geometry));
      assert.equal(await menu.isVisible(), true);
      if (classic) {
        assert.equal(await options.locator(".song-options-label").evaluate((icon) =>
          getComputedStyle(icon, "::after").content), '"▾"');
      }
      detail.once("dialog", (dialog) => dialog.dismiss());
      await clear.click();
      assert.equal(await detail.locator("#songList .song-card").count(), 8);
      await detail.locator(".brand h1").click();
      assert.equal(await options.evaluate((element) => element.open), false);
      await options.locator("summary").click();
      await menu.waitFor({ state: "visible" });
      assert.deepEqual(await detail.evaluate(() => window.menuOpeningVisibility), ["hidden", "hidden"]);
    }
  });

  await t.test("song sidebar stays visible without a toggle", async (t) => {
    const detail = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => detail.close());
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    const sidebar = detail.locator("#pageSidebar"), paper = detail.locator("#paperStack");
    const before = await paper.boundingBox(), side = await sidebar.boundingBox();
    assert.ok(side.x + side.width < before.x);
    assert.equal(await sidebar.isVisible(), true);
    assert.equal((await paper.boundingBox()).x, before.x);
    assert.equal(await detail.locator("#sidebarToggle, #previewToggle").count(), 0);
  });

  await t.test("sidebar fills available space without covering the sheet", async (t) => {
    const detail = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => detail.close());
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    const sidebar = detail.locator("#pageSidebar"), paper = detail.locator("#paperStack");
    for (const width of [1280, 1920, 1160, 1024]) {
      await detail.setViewportSize({ width, height: 900 });
      const side = await sidebar.boundingBox(), sheet = await paper.boundingBox();
      const gap = sheet.x - side.x - side.width;
      assert.ok(gap >= 6 && gap <= 16, `Unexpected gap at ${width}px: ${gap}px`);
      if (width >= 1280) assert.ok(side.width > 150, `Sidebar did not expand at ${width}px`);
    }
  });

  await t.test("dragging song titles and menu moves preserve content and undo", async (t) => {
    const detail = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => detail.close());
    await detail.addInitScript(() => {
      if (localStorage.getItem("worship-notes-sheet-v1")) return;
      const text = "Same (C)\nAlpha\n\f\nMore\n\f\nOther (G)\nBravo\nSame (C)\nCharlie";
      localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
        text, chords: { [text.indexOf("Alpha")]: "C", [text.indexOf("Bravo")]: "G", [text.indexOf("Charlie")]: "D" },
        pauses: { [text.indexOf("More")]: ["Am"] }, extras: { [text.length]: ["D7"] },
        songLayouts: [{ title: "Same (C)", occurrence: 0, columns: 1 },
          { title: "Other (G)", occurrence: 0, columns: 2 },
          { title: "Same (C)", occurrence: 1, columns: 2 }]
      }));
    });
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 3);
    const original = await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")));
    const songs = detail.locator("#songList .song-card");
    await songs.nth(2).locator(".song-title").dragTo(songs.nth(0).locator(".song-title"));
    await detail.waitForFunction(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text.startsWith("Same (C)\nCharlie"));
    const moved = await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")));
    assert.equal(moved.text, "Same (C)\nCharlie\n\f\nSame (C)\nAlpha\n\f\nMore\nOther (G)\nBravo");
    assert.equal(moved.chords[moved.text.indexOf("Alpha")], "C");
    assert.equal(moved.chords[moved.text.indexOf("Bravo")], "G");
    assert.equal(moved.chords[moved.text.indexOf("Charlie")], "D");
    assert.deepEqual(moved.pauses[moved.text.indexOf("More")], ["Am"]);
    assert.deepEqual(moved.extras[moved.text.indexOf("Charlie") + "Charlie".length], ["D7"]);
    assert.deepEqual(moved.songLayouts.map((song) => song.columns), [2, 1, 2]);
    await detail.keyboard.press("Control+z");
    await detail.waitForFunction((text) => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text === text, original.text);
    await songs.nth(1).locator(".song-options summary").click();
    await detail.getByRole("button", { name: "Edit Other (G)" }).click();
    assert.equal(await detail.locator("#lyrics").evaluate((element) => element.contains(document.activeElement)), true);
    assert.equal(await detail.evaluate(() => document.activeElement.value ?? document.activeElement.textContent), "Other (G)");
    await songs.nth(1).locator(".song-options summary").click();
    await detail.getByRole("button", { name: "Move Other (G) down" }).click();
    await detail.waitForFunction(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text.endsWith("Other (G)\nBravo"));
    const keyboardMove = await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")));
    assert.deepEqual(keyboardMove.songLayouts.map((song) => song.columns), [1, 2, 2]);
    await detail.reload();
    assert.equal(await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text), keyboardMove.text);
  });

  await t.test("dragging shows insertion lines and drops before or after songs", async (t) => {
    const detail = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "First (C)\nAlpha\nSecond (G)\nBravo\nThird (D)\nCharlie", chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 3);
    const cards = detail.locator("#songList .song-card");
    assert.deepEqual(await cards.evaluateAll((items) => items.map((item) => getComputedStyle(item).borderBottomWidth)),
      ["0px", "0px", "0px"]);
    async function drag(from, to, after) {
      const source = await cards.nth(from).locator(".song-title").boundingBox();
      const target = await cards.nth(to).boundingBox();
      await detail.mouse.move(source.x + 10, source.y + source.height / 2);
      await detail.mouse.down();
      await detail.mouse.move(source.x + 30, source.y + source.height / 2, { steps: 4 });
      await detail.mouse.move(target.x + 10, after ? target.y + target.height - 2 : target.y + 2, { steps: 8 });
      await detail.mouse.move(target.x + 11, after ? target.y + target.height - 2 : target.y + 2);
      await detail.waitForFunction(({ index, position }) =>
        document.querySelectorAll("#songList .song-card")[index]?.classList.contains(position),
      { index: to, position: after ? "drop-after" : "drop-before" });
      await detail.mouse.up();
    }
    await drag(2, 0, false);
    await detail.waitForFunction(() => document.querySelector("#songList .song-title")?.textContent === "Third (D)");
    await drag(0, 2, true);
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-title")[2]?.textContent === "Third (D)");
    await detail.waitForTimeout(100);
    assert.equal(await detail.locator(".drop-before, .drop-after").count(), 0);
    const before = await detail.evaluate(() => localStorage.getItem("worship-notes-sheet-v1"));
    await drag(0, 1, false);
    assert.equal(await detail.evaluate(() => localStorage.getItem("worship-notes-sheet-v1")), before);
    assert.equal(await detail.locator(".drop-before, .drop-after").count(), 0);
    await cards.nth(1).locator(".song-title").dragTo(cards.nth(0).locator(".song-title"));
    await detail.waitForFunction(() => document.querySelector("#songList .song-title")?.textContent === "Second (G)");
    assert.equal(await detail.locator(".drop-before, .drop-after").count(), 0);
  });

  await t.test("song stacks reflect their page counts", async (t) => {
    const detail = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "First (C)\nAlpha\nSecond (G)\nBravo\n\f\nMore\nThird (D)\nCharlie\n\f\nMore\n\f\nEnd",
      chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 3);
    const cards = detail.locator("#songList .song-card");
    assert.deepEqual(await cards.evaluateAll((items) =>
      items.map((item) => item.querySelectorAll(".song-sheet").length)), [0, 1, 2]);
    const layers = await cards.nth(2).locator(".song-sheet").evaluateAll((items) =>
      items.map((item) => item.getBoundingClientRect().x));
    const front = await cards.nth(2).locator(".song-heading").boundingBox();
    assert.ok(layers[0] > layers[1] && layers[1] > front.x);
    async function checkDropLines() {
      const positions = await cards.evaluateAll((items) => items.slice(0, -1).map((item, index) => {
        const next = items[index + 1], stack = item.querySelector(".song-stack");
        const bottom = stack.getBoundingClientRect().bottom + parseFloat(getComputedStyle(stack).marginBottom);
        const top = next.querySelector(".song-heading").getBoundingClientRect().top;
        item.classList.add("drop-after");
        next.classList.add("drop-before");
        const after = getComputedStyle(item, "::after"), before = getComputedStyle(next, "::before");
        const result = {
          middle: (bottom + top) / 2,
          after: item.getBoundingClientRect().bottom - parseFloat(after.bottom) - parseFloat(after.height) / 2,
          before: next.getBoundingClientRect().top + parseFloat(before.top) + parseFloat(before.height) / 2
        };
        item.classList.remove("drop-after");
        next.classList.remove("drop-before");
        return result;
      }));
      for (const { middle, after, before } of positions) {
        assert.ok(Math.abs(after - middle) < 0.1, `After line ${after} is not centered at ${middle}`);
        assert.ok(Math.abs(before - middle) < 0.1, `Before line ${before} is not centered at ${middle}`);
      }
    }
    await checkDropLines();
    assert.equal(await detail.locator(".page-thumbnail, .page-card, #previewToggle").count(), 0);
  });

  await t.test("untitled songs cannot be moved across titled songs", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    const text = "Untitled lyrics\nFirst (C)\nAlpha";
    await detail.addInitScript((value) => localStorage.setItem("worship-notes-sheet-v1",
      JSON.stringify({ text: value, chords: {}, pauses: {}, extras: {} })), text);
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.locator("#songList .song-card").first().locator(".song-options summary").click();
    await detail.getByRole("button", { name: "Move Untitled song down" }).click();
    assert.match(await detail.locator("#pageError").textContent(), /Add a title with a key/);
    assert.equal(await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text), text);
  });

  await t.test("song controls keep layouts independent and clear one song", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => {
      if (localStorage.getItem("worship-notes-sheet-v1")) return;
      const first = Array.from({ length: 30 }, (_, i) => `Alpha ${i}`).join("\n");
      const second = Array.from({ length: 4 }, (_, i) => `Bravo ${i}`).join("\n");
      const text = `Song A (C)\n${first}\nSong B (G)\n${second}`;
      localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
        text,
        chords: { [text.indexOf("Alpha 29")]: "C", [text.indexOf("Bravo 0")]: "G" },
        pauses: {}, extras: {}
      }));
    });
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 2);
    assert.equal(await detail.getByRole("button", { name: "Clear Sheet" }).count(), 1);
    const songs = detail.locator("#songList .song-card");
    assert.equal(await songs.nth(0).locator(".song-title").textContent(), "Song A (C)");
    assert.equal(await songs.nth(1).locator(".song-title").textContent(), "Song B (G)");
    await songs.nth(0).locator(".song-options summary").click();
    await songs.nth(0).getByRole("button", { name: "Double column" }).click();
    await detail.waitForFunction(() =>
      JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).songLayouts[0].columns === 1 &&
      document.querySelectorAll("#paperStack > .paper-page").length === 3);
    assert.equal(await songs.locator(".song-page-label").count(), 0);
    assert.deepEqual(await songs.evaluateAll((items) => items.map((item) =>
      item.querySelectorAll(".song-sheet").length)), [1, 0]);
    const columnCounts = await detail.locator("#lyrics > .lyrics").evaluateAll((groups) =>
      groups.map((group) => getComputedStyle(group).columnCount));
    assert.deepEqual(columnCounts, ["1", "2"]);
    const chordInputs = detail.locator("#lyrics .chord-input");
    const firstChord = await chordInputs.evaluateAll((inputs) => inputs.findIndex((input) => input.value === "C"));
    assert.notEqual(firstChord, -1);
    await chordInputs.nth(firstChord).focus();
    await chordInputs.nth(firstChord).press("ArrowDown");
    assert.ok(await detail.evaluate((index) =>
      [...document.querySelectorAll("#lyrics .chord-input")].indexOf(document.activeElement) > index, firstChord));
    const download = detail.waitForEvent("download");
    await detail.getByRole("button", { name: "Export Json" }).click();
    const exported = JSON.parse(await fs.readFile(await (await download).path(), "utf8"));
    assert.deepEqual(exported.songLayouts.map((song) => song.columns), [1, 2]);

    await detail.reload();
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 2);
    assert.deepEqual(await detail.locator("#lyrics > .lyrics").evaluateAll((groups) =>
      groups.map((group) => getComputedStyle(group).columnCount)), ["1", "2"]);
    detail.once("dialog", (dialog) => dialog.accept());
    await songs.nth(0).locator(".song-options summary").click();
    await songs.nth(0).getByRole("button", { name: "Clear Song" }).click();
    await detail.waitForFunction(() => {
      const saved = JSON.parse(localStorage.getItem("worship-notes-sheet-v1"));
      return saved.text.startsWith("Song B (G)") && !saved.text.includes("Alpha 0");
    });
    const remaining = JSON.parse(await detail.evaluate(() => localStorage.getItem("worship-notes-sheet-v1")));
    assert.ok(remaining.text.includes("Bravo 0"));
    assert.ok(!Object.values(remaining.chords).includes("C"));
    assert.ok(Object.values(remaining.chords).includes("G"));
    assert.equal(await detail.locator("#songList .song-card").count(), 1);
    assert.equal(await songs.first().locator(".song-sheet").count(), 0);
  });

  await t.test("server library saves and restores one song with its formatting", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    const savedSongs = [];
    await detail.route("**/api/chords/songs", async (route) => {
      const request = route.request();
      assert.equal(request.headers()["x-song-library-password"], undefined);
      if (request.method() === "POST") {
        const song = request.postDataJSON();
        savedSongs.push({ ...song, savedAt: new Date().toISOString() });
        return route.fulfill({ status: 201, json: { id: 1 } });
      }
      return route.fulfill({ json: { songs: savedSongs } });
    });
    await detail.addInitScript(() => {
      const text = "First (C)\nAlpha\n\f\nSecond (G)\nBravo";
      localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
        text, chords: { [text.indexOf("Alpha")]: "C", [text.indexOf("Bravo")]: "G" },
        pauses: { [text.length]: ["Am"] }, extras: { [text.length]: ["D"] },
        songLayouts: [{ title: "First (C)", occurrence: 0, columns: 2 },
          { title: "Second (G)", occurrence: 0, columns: 1 }]
      }));
    });
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 2);
    await detail.locator("#songList .song-card").nth(1).locator(".song-options summary").click();
    await detail.getByRole("button", { name: "Save Second (G) to server" }).click();
    assert.equal(await detail.locator('#songLibrary input[type="password"]').count(), 0);
    await detail.locator("#submitSongLibrary").click();
    await detail.locator("#songLibrary").waitFor({ state: "hidden" });
    assert.equal(savedSongs.length, 1);
    assert.equal(savedSongs[0].data.text, "Second (G)\nBravo");
    assert.deepEqual(savedSongs[0].data.chords, { 11: "G" });
    assert.deepEqual(savedSongs[0].data.pauses, { 16: ["Am"] });
    assert.deepEqual(savedSongs[0].data.extras, { 16: ["D"] });
    assert.equal(savedSongs[0].data.songLayouts[0].columns, 1);
    await detail.locator("#songList .song-card").first().locator(".song-options summary").click();
    await detail.getByRole("button", { name: "Save First (C) to server" }).click();
    await detail.locator("#submitSongLibrary").click();
    await detail.locator("#songLibrary").waitFor({ state: "hidden" });
    assert.equal(savedSongs[1].data.text, "First (C)\nAlpha\n");
    assert.deepEqual(savedSongs[1].data.chords, { 10: "C" });
    await detail.getByRole("button", { name: "Library" }).click();
    await detail.locator("#songLibraryList button").filter({ hasText: "Second (G)" }).click();
    await detail.locator('#importChoice button[value="replace"]').click();
    await detail.waitForFunction(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text === "Second (G)\nBravo");
    const restored = await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")));
    assert.equal(restored.text, "Second (G)\nBravo");
    assert.deepEqual(restored.chords, { 11: "G" });
    assert.deepEqual(restored.pauses, { 16: ["Am"] });
    assert.deepEqual(restored.extras, { 16: ["D"] });
    assert.equal(restored.songLayouts[0].columns, 1);
    await detail.getByRole("button", { name: "Library" }).click();
    await detail.locator("#songLibraryList button").filter({ hasText: "First (C)" }).click();
    await detail.locator('#importChoice button[value="append"]').click();
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 2);
    const appended = await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")));
    assert.ok(appended.text.startsWith("Second (G)\nBravo"));
    assert.ok(appended.text.includes("First (C)\nAlpha"));
    assert.deepEqual(Object.values(appended.chords).sort(), ["C", "G"]);
    await detail.keyboard.press("Control+z");
    await detail.waitForFunction(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text === "Second (G)\nBravo");
  });

  await t.test("library loads immediately and offers retry on failure", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    let requests = 0;
    await detail.route("**/api/chords/songs", async (route) => {
      requests++;
      await route.fulfill(requests === 1 ?
        { status: 503, json: { error: "Unavailable" } } : { json: { songs: [] } });
    });
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.getByRole("button", { name: "Library", exact: true }).click();
    await detail.getByText("Could not access song library: Unavailable").waitFor();
    assert.equal(requests, 1);
    await detail.getByRole("button", { name: "Retry" }).click();
    await detail.getByText("No songs saved yet.").waitFor();
    assert.equal(requests, 2);
    assert.equal(await detail.getByRole("button", { name: "Retry" }).isVisible(), false);
  });

  await t.test("library has a title-bar close button and a scrollable song list", async (t) => {
    for (const theme of ["windows-95", "modern"]) {
      const detail = await browser.newPage({ viewport: { width: 1280, height: 600 } });
      t.after(() => detail.close());
      await detail.addInitScript((theme) => {
        localStorage.setItem("chords-theme-v1", theme);
        localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
          text: "Existing (C)\nLyrics", chords: {}, pauses: {}, extras: {}
        }));
      }, theme);
      await detail.route("**/api/chords/songs", (route) => route.fulfill({
        json: { songs: Array.from({ length: 24 }, (_, index) => ({
          name: `Song ${index + 1} (C)`, savedAt: "2026-01-01T00:00:00Z",
          data: { text: `Song ${index + 1} (C)\nLyrics`, chords: {}, pauses: {}, extras: {} }
        })) }
      }));
      await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
      await detail.getByRole("button", { name: "Library", exact: true }).click();
      const dialog = detail.locator("#songLibrary"), close = detail.getByRole("button", { name: "Close library" });
      const header = await dialog.locator(".library-header").boundingBox(), closeBox = await close.boundingBox();
      assert.ok(closeBox.x + closeBox.width <= header.x + header.width &&
        closeBox.y >= header.y && closeBox.y + closeBox.height <= header.y + header.height);
      await detail.waitForFunction(() => document.querySelectorAll("#songLibraryList button").length === 24);
      assert.ok(await detail.locator("#songLibraryList").evaluate((list) => list.scrollHeight > list.clientHeight));
      await detail.locator("#songLibraryList button").last().click();
      await detail.locator('#importChoice button[value="cancel"]').click();
      await detail.getByRole("button", { name: "Library", exact: true }).click();
      await close.click();
      assert.equal(await dialog.isVisible(), false);
    }
  });

  await t.test("library sorts by saved date or song name and restores the selected song", async (t) => {
    for (const theme of ["windows-95", "modern"]) {
      const detail = await browser.newPage();
      t.after(() => detail.close());
      await detail.addInitScript((theme) => {
        localStorage.setItem("chords-theme-v1", theme);
        localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
          text: "Existing (C)\nLyrics", chords: {}, pauses: {}, extras: {}
        }));
      }, theme);
      let requests = 0;
      await detail.route("**/api/chords/songs", (route) => {
        requests++;
        return route.fulfill({ json: { songs: [
          { name: "Zebra (C)", savedAt: "2025-01-01T00:00:00Z", data: { text: "Zebra (C)\nZ", chords: {}, pauses: {}, extras: {} } },
          { name: "apple (C)", savedAt: "2026-03-01T00:00:00Z", data: { text: "apple (C)\nA", chords: {}, pauses: {}, extras: {} } },
          { name: "Middle (C)", savedAt: "2025-06-01T00:00:00Z", data: { text: "Middle (C)\nM", chords: {}, pauses: {}, extras: {} } }
        ] } });
      });
      await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
      await detail.getByRole("button", { name: "Library", exact: true }).click();
      const rows = detail.locator("#songLibraryList .library-name span:last-child");
      const names = () => rows.allTextContents();
      const song = detail.locator("#sortLibraryName"), saved = detail.locator("#sortLibraryDate");
      await saved.waitFor({ state: "visible" });
      await detail.waitForFunction(() => document.querySelectorAll("#songLibraryList li").length === 3);
      assert.deepEqual(await names(), ["apple (C)", "Middle (C)", "Zebra (C)"]);
      assert.match(await saved.getAttribute("aria-label"), /sorted newest first/);
      assert.equal(await detail.locator("#songLibraryCount").textContent(), "3 songs");
      await saved.click();
      assert.deepEqual(await names(), ["Zebra (C)", "Middle (C)", "apple (C)"]);
      await song.focus();
      await detail.keyboard.press("Enter");
      assert.deepEqual(await names(), ["apple (C)", "Middle (C)", "Zebra (C)"]);
      assert.match(await song.getAttribute("aria-label"), /sorted A to Z/);
      await song.click();
      assert.deepEqual(await names(), ["Zebra (C)", "Middle (C)", "apple (C)"]);
      await saved.click();
      assert.deepEqual(await names(), ["apple (C)", "Middle (C)", "Zebra (C)"]);
      assert.equal(requests, 1);
      await detail.locator("#songLibraryList button").last().click();
      await detail.locator('#importChoice button[value="replace"]').click();
      await detail.waitForFunction(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text === "Zebra (C)\nZ");
    }
  });

  await t.test("library close is disabled while a song is saving", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "First (C)\nAlpha", chords: {}, pauses: {}, extras: {}
    })));
    let release, started;
    const saving = new Promise((resolve) => { started = resolve; });
    const response = new Promise((resolve) => { release = resolve; });
    t.after(() => release());
    await detail.route("**/api/chords/songs", async (route) => {
      started();
      await response;
      await route.fulfill({ status: 201, json: { id: 1 } });
    });
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.locator("#songList .song-options summary").click();
    await detail.getByRole("button", { name: "Save First (C) to server" }).click();
    await detail.getByRole("button", { name: "Save song" }).click();
    await saving;
    assert.equal(await detail.getByRole("button", { name: "Close library" }).isDisabled(), true);
    await detail.keyboard.press("Escape");
    assert.equal(await detail.locator("#songLibrary").isVisible(), true);
    release();
    await detail.locator("#songLibrary").waitFor({ state: "hidden" });
  });

  await t.test("new songs default to double columns and toggles respond to a held click", async (t) => {
    const detail = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "First (C)\nAlpha", chords: {}, pauses: {}, extras: {}, columns: 1
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.locator("#songList .song-card").waitFor();
    await detail.locator("#lyrics .virtual-line .lyric-input").fill("Second (G)");
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 2);
    await detail.waitForTimeout(250);
    const songs = detail.locator("#songList .song-card");
    assert.deepEqual(await detail.locator("#lyrics > .lyrics").evaluateAll((groups) =>
      groups.map((group) => group.dataset.columns)), ["1", "2"]);
    await songs.nth(1).locator(".song-options summary").click();
    await detail.waitForTimeout(100);
    const button = songs.nth(1).getByRole("button", { name: "Double column" });
    await button.scrollIntoViewIfNeeded();
    await detail.locator("#lyrics .lyric-input").first().evaluate((input) => input.focus({ preventScroll: true }));
    await detail.waitForTimeout(50);
    const box = await button.boundingBox();
    await detail.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await detail.mouse.down();
    await detail.waitForTimeout(100);
    await detail.mouse.up();
    await detail.waitForFunction(() =>
      JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).songLayouts[1].columns === 1 &&
      document.querySelector('#songList .song-card[data-song="1"] [data-action="song-layout"]')?.textContent === "Single column");
    assert.equal(await songs.nth(1).locator('[data-action="song-layout"]').textContent(), "Single column");
    await songs.nth(1).getByRole("button", { name: "Single column" }).click();
    await detail.waitForFunction(() =>
      JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).songLayouts[1].columns === 2);
  });

  await t.test("clearing songs removes boundary page breaks without leaving blank pages", async (t) => {
    for (const index of [0, 1, 2]) {
      const detail = await browser.newPage();
      t.after(() => detail.close());
      await detail.addInitScript(() => {
        const text = "First (C)\nAlpha\n\f\nMiddle (G)\nBravo\n\f\nLast (D)\nCharlie";
        localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
          text, chords: { [text.indexOf("Alpha")]: "C", [text.indexOf("Bravo")]: "G", [text.indexOf("Charlie")]: "D" },
          pauses: {}, extras: { [text.length]: ["D7"] }
        }));
      });
      await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
      await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 3);
      detail.once("dialog", (dialog) => dialog.accept());
      await detail.locator("#songList .song-card").nth(index).locator(".song-options summary").click();
      await detail.locator("#songList .song-card").nth(index).locator('[data-action="song-clear"]').click();
      await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 2);
      const saved = await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")));
      assert.equal(await detail.locator("#paperStack > .paper-page").count(), 2);
      assert.ok(!saved.text.endsWith("\f\n"), "a boundary page break should not be left at the end");
      assert.deepEqual(Object.values(saved.chords).sort(), [["D", "G"], ["C", "D"], ["C", "G"]][index]);
      assert.deepEqual(Object.values(saved.extras), index === 2 ? [] : [["D7"]]);
    }
  });

  await t.test("clearing an untitled song removes its chord anchors and can be undone", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "Alpha\nSecond (G)\nBravo", chords: { 0: "C" }, pauses: { 0: ["Dm"] }, extras: { 5: ["F"] }
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 2);
    detail.once("dialog", (dialog) => dialog.accept());
    await detail.locator("#songList .song-options summary").first().click();
    await detail.locator('#songList .song-card [data-action="song-clear"]').first().click();
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 1);
    const saved = await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")));
    assert.equal(saved.text, "Second (G)\nBravo");
    assert.deepEqual([saved.chords, saved.pauses, saved.extras], [{}, {}, {}]);
    await detail.keyboard.press("Control+z");
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 2);
    const restored = await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")));
    assert.deepEqual([restored.chords, restored.pauses, restored.extras], [{ 0: "C" }, { 0: ["Dm"] }, { 5: ["F"] }]);
  });

  await t.test("sidebar lists songs and stays inset while scrolling", async (t) => {
    const detail = await browser.newPage({ viewport: { width: 1280, height: 250 } });
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "Prelude text\nFirst (C)\nAlpha\nSecond (G)\nBravo", chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    const songs = detail.locator("#songList .song-card");
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 3);
    assert.deepEqual(await songs.locator(".song-title").allTextContents(), ["Untitled song", "First (C)", "Second (G)"]);
    const sidebar = detail.locator("#pageSidebar");
    const dimensions = await sidebar.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, height: element.clientHeight, content: element.scrollHeight };
    });
    assert.ok(dimensions.top >= 20 && dimensions.bottom <= 230, JSON.stringify(dimensions));
    assert.ok(dimensions.content > dimensions.height, "long sidebar should scroll within the inset");
    await sidebar.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await songs.nth(2).locator(".song-options summary").click();
    await songs.nth(2).getByRole("button", { name: "Double column" }).click();
    await detail.waitForFunction(() => {
      const button = document.querySelector('#songList .song-card[data-song="2"] [data-action="song-layout"]');
      return button?.textContent === "Single column" && document.activeElement === button;
    });
    assert.ok(await sidebar.evaluate((element) => element.scrollTop > 0), "sidebar scroll should survive updates");
  });

  await t.test("long sheets do not show page previews or links", async (t) => {
    const detail = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "First (C)\nAlpha\n\f\nBravo\n\f\nCharlie\n\f\nDelta", chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.waitForFunction(() => document.querySelectorAll("#paperStack > .paper-page").length === 4);
    assert.equal(await detail.getByRole("button", { name: "Go to page 4", includeHidden: true }).count(), 0);
    assert.equal(await detail.locator(".page-number").count(), 0);
    assert.equal(await detail.locator(".song-preview, .page-thumbnail, .page-card, #previewToggle").count(), 0);
    assert.equal(await detail.getByRole("button", { name: /Move page/ }).count(), 0);
    assert.equal(await detail.locator("#songList .song-sheet").count(), 3);
    await detail.locator("#songList .song-options summary").click();
    await detail.getByRole("button", { name: "Double column" }).click();
    await detail.waitForFunction(() =>
      document.querySelector('#songList [data-action="song-layout"]')?.textContent === "Single column");
    await detail.locator("#paperStack > .paper-page").last().scrollIntoViewIfNeeded();
    assert.equal(await detail.locator(".song-preview, .page-thumbnail, .page-card, #previewToggle").count(), 0);
  });

  await t.test("an empty sheet still has an editable page", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "", chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.locator("#paperStack > .paper-page").waitFor();
    assert.equal(await detail.locator("#paperStack > .paper-page").count(), 1);
    assert.equal(await detail.locator("#songList .song-card").count(), 0);
  });

  await t.test("page snapshots contain only their song, including fragmented lines", async (t) => {
    for (const fragmented of [false, true]) {
      const detail = await browser.newPage();
      t.after(() => detail.close());
      await detail.addInitScript((split) => {
        const content = split ? `Verse ${Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ")}` : "Alpha";
        const text = `First (C)\n${content}\nSecond (G)\nBravo\nThird (D)\nCharlie`;
        localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({ text, chords: {}, pauses: {}, extras: {} }));
      }, fragmented);
      await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
      await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 3);
      if (fragmented) {
        assert.ok(await detail.locator('#lyrics [data-line="1"]').evaluate((row) => row.getClientRects().length > 1));
      }
      const secondPage = 1 + await detail.locator("#songList .song-card").first().locator(".song-sheet").count();
      const groups = await detail.locator("#paperStack > .paper-page").nth(secondPage)
        .locator(".page-snapshot .lyrics").evaluateAll((items) => items.map((item) => item.dataset.songIndex));
      assert.deepEqual(groups, ["1"]);
      await detail.locator("#paperStack > .paper-page").nth(secondPage)
        .locator('.page-snapshot [data-line="3"] .word .lyric-input').click();
      await detail.locator('#lyrics [data-line="3"] .word .lyric-input').fill("Bravely");
      await detail.waitForFunction(() =>
        JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text.includes("Bravely"));
      await detail.waitForFunction(() => document.querySelector("#printPages")?.textContent.includes("Bravely"));
      const printed = await detail.locator("#printPages .print-page").evaluateAll((pages) =>
        pages.map((page) => page.textContent));
      assert.ok(printed.some((text) => text.includes("Bravely")));
      assert.ok(printed.some((text) => text.includes("Charlie")));
    }
  });

  await t.test("song titles navigate without rearranging songs", async () => {
    const before = await page.evaluate(() => localStorage.getItem("worship-notes-sheet-v1"));
    await page.getByRole("button", { name: "Go to Second (G)" }).click();
    assert.equal(await page.evaluate(() => localStorage.getItem("worship-notes-sheet-v1")), before);
    assert.equal(await page.getByRole("button", { name: /Move page/ }).count(), 0);
    await page.locator("#songList .song-card").nth(1).locator(".song-options summary").click();
    await page.getByRole("button", { name: "Move Second (G) up" }).click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text.startsWith("Second"));
  });

  await t.test("song navigation stays reachable at narrow desktop widths", async () => {
    await page.setViewportSize({ width: 550, height: 900 });
    await page.getByRole("button", { name: "Go to Second (G)" }).scrollIntoViewIfNeeded();
    assert.equal(await page.getByRole("button", { name: "Go to Second (G)" }).isVisible(), true);
    await page.getByRole("button", { name: "Print / PDF" }).scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(() => window.scrollX > 0));
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  await t.test("Tag is formatted as a section heading", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "Song (C)\nTag\nEnding",
      chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    const tag = detail.locator('#lyrics [data-line="1"]');
    await tag.waitFor();
    assert.ok((await tag.getAttribute("class")).includes("section-cue"));
    assert.equal(await tag.locator(".chord-input").count(), 0);
    assert.equal(await tag.locator(".lyric-input").inputValue(), "Tag");
  });

  await t.test("Refrain is a section heading with formatted notes", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "Song (C)\nRefrain\nRefrain 2: Quietly\nrefrain - Softly\nRefrainable lyric",
      chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    const rows = detail.locator("#lyrics .lyric-line");
    for (const index of [1, 2, 3]) {
      assert.ok((await rows.nth(index).getAttribute("class")).includes("section-cue"));
      assert.equal(await rows.nth(index).locator(".chord-input").count(), 0);
    }
    assert.ok(await rows.nth(4).locator(".chord-input").count() > 0);
    for (const [index, prefix] of [[2, "Refrain 2:"], [3, "refrain -"]]) {
      const display = rows.nth(index).locator(".formatted-display");
      assert.equal(await display.locator("strong").textContent(), prefix);
      assert.equal(await display.evaluate((element) => getComputedStyle(element).fontStyle), "italic");
      assert.equal(await display.locator("strong").evaluate((element) => getComputedStyle(element).fontWeight), "700");
    }
    await detail.waitForFunction(() => document.querySelectorAll("#printPages .section-heading").length === 2);
    assert.deepEqual(await detail.locator("#printPages .section-heading .formatted-display strong").evaluateAll((nodes) =>
      nodes.map((node) => node.textContent)), ["Refrain 2:", "refrain -"]);
  });

  await t.test("line spacing is consistent while bar lines stay close to their headings", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => {
      const text = "Song (C)\nIntro: | C / / / |\n| C / / / |\n| F / / / |\nChorus\nInstrumental: | G / / / |\n| Am / / / |\nWords here\n\nVerse 1: | G / / / |\n| C / / / |";
      localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
        text, chords: { [text.indexOf("Words")]: "C" }, pauses: {}, extras: {}
      }));
    });
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    const spacing = await detail.locator("#lyrics").evaluate((lyrics) => {
      const rows = [...lyrics.querySelectorAll(".lyric-line:not(.virtual-line)")];
      return {
        tops: rows.map((row) => row.querySelector(
          ".formatted-display, .line-size, .lyric-size, .tail-slot .lyric-input"
        ).getBoundingClientRect().top),
        barLines: rows.map((row) => row.classList.contains("bar-line") &&
          !row.matches(".label-line, .intro, .section-heading")),
        fontSize: parseFloat(getComputedStyle(rows[0]).fontSize)
      };
    });
    for (let i = 1; i < spacing.tops.length; i++) {
      const difference = spacing.tops[i] - spacing.tops[i - 1];
      assert.ok(Math.abs(difference - spacing.fontSize * (spacing.barLines[i] ? 1.3 : 2.6)) < 1,
        `line ${i} spacing: ${difference}`);
    }
    const lyric = detail.locator('#lyrics [data-line="7"]');
    const chord = lyric.locator(".word .chord-input").first();
    assert.equal(await chord.inputValue(), "C");
    const [chordBounds, lyricBounds] = await Promise.all([
      chord.boundingBox(), lyric.locator(".lyric-input").first().boundingBox()
    ]);
    assert.ok(chordBounds.y + chordBounds.height <= lyricBounds.y + 1);
    await detail.waitForFunction(() => document.querySelectorAll("#printPages .print-row-clip").length === 11);
    const printTops = await detail.locator("#printPages").evaluate((pages) =>
      [...pages.querySelectorAll(".print-row-clip")].map((clip) =>
        clip.querySelector(".formatted-display, .lyric-input.print-text").getBoundingClientRect().top));
    for (let i = 1; i < printTops.length; i++) {
      assert.ok(Math.abs((printTops[i] - printTops[i - 1]) - spacing.fontSize * (spacing.barLines[i] ? 1.3 : 2.6)) < 1,
        `printed line ${i} spacing: ${printTops[i] - printTops[i - 1]}`);
    }
  });

  await t.test("section heading notes are italic and regular weight", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "Song (C)\nVerse 1: (Band in)\nInterlude - Band in\nRepeat Chorus 2x\nRepeat Bridge - Band in",
      chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    const headings = detail.locator("#lyrics .section-heading");
    await headings.first().waitFor();
    assert.equal(await headings.count(), 3);
    const repeatChorus = detail.locator('#lyrics [data-line="3"]');
    assert.ok((await repeatChorus.getAttribute("class")).includes("section-cue"));
    assert.equal(await repeatChorus.locator(".chord-input").count(), 0);
    assert.equal(await repeatChorus.locator(".lyric-input").inputValue(), "Repeat Chorus 2x");
    assert.deepEqual(await headings.locator(".formatted-display").evaluateAll((displays) =>
      displays.map((display) => ({
        prefix: display.querySelector("strong").textContent,
        text: display.textContent,
        style: getComputedStyle(display).fontStyle,
        weight: getComputedStyle(display).fontWeight,
        prefixStyle: getComputedStyle(display.querySelector("strong")).fontStyle,
        prefixWeight: getComputedStyle(display.querySelector("strong")).fontWeight
      }))), [
      { prefix: "Verse 1:", text: "Verse 1: (Band in)", style: "italic", weight: "400", prefixStyle: "normal", prefixWeight: "700" },
      { prefix: "Interlude -", text: "Interlude - Band in", style: "italic", weight: "400", prefixStyle: "normal", prefixWeight: "700" },
      { prefix: "Repeat Bridge -", text: "Repeat Bridge - Band in", style: "italic", weight: "400", prefixStyle: "normal", prefixWeight: "700" }
    ]);
    await headings.nth(0).locator(".lyric-input").focus();
    assert.deepEqual(await headings.nth(0).locator(".lyric-input").evaluate((input) => ({
      style: getComputedStyle(input).fontStyle,
      weight: getComputedStyle(input).fontWeight,
      prefixStyle: getComputedStyle(input.querySelector("strong")).fontStyle,
      prefixWeight: getComputedStyle(input.querySelector("strong")).fontWeight
    })), { style: "italic", weight: "400", prefixStyle: "normal", prefixWeight: "700" });
    await detail.waitForFunction(() => document.querySelectorAll("#printPages .section-heading .formatted-display").length === 3);
    await detail.emulateMedia({ media: "print" });
    assert.deepEqual(await detail.locator("#printPages .section-heading .formatted-display").evaluateAll((displays) =>
      displays.map((display) => [
        getComputedStyle(display).fontStyle,
        getComputedStyle(display.querySelector("strong")).fontWeight
      ])), [["italic", "700"], ["italic", "700"], ["italic", "700"]]);
  });

  await t.test("heading notes keep bars and time signatures upright and editable", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    const heading = "Intro: (Piano line) 4/4 |G / / / | / / / D | C / / / | / / / / | ending";
    await detail.addInitScript((line) => {
      if (!localStorage.getItem("worship-notes-sheet-v1")) {
        localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
          text: `Song (C)\n${line}\n| 6/8 G/B |`, chords: {}, pauses: {}, extras: {}
        }));
      }
    }, heading);
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    const row = detail.locator('#lyrics [data-line="1"]');
    const display = row.locator(".formatted-display");
    const check = async (container, text, meter) => {
      assert.equal(await container.textContent(), text);
      assert.equal(await container.locator("strong").textContent(), "Intro:");
      const notation = container.locator(".bar-notation");
      assert.equal(await notation.textContent(), "|G / / / | / / / D | C / / / | / / / / |");
      assert.equal(await notation.evaluate((node) => getComputedStyle(node).fontStyle), "normal");
      const fraction = container.locator(".time-signature");
      assert.equal(await fraction.textContent(), meter);
      assert.equal(await fraction.evaluate((node) => getComputedStyle(node).fontStyle), "normal");
      const [numerator, denominator] = await Promise.all([
        fraction.locator(".numerator").boundingBox(), fraction.locator(".denominator").boundingBox()
      ]);
      assert.ok(numerator.y < denominator.y, "time signature should be vertically stacked");
      assert.equal(await container.evaluate((node) => getComputedStyle(node).fontStyle), "italic");
    };
    await check(display, heading, "4/4");
    const input = row.locator(".lyric-input");
    await input.focus();
    await check(input, heading, "4/4");
    await input.locator(".denominator").evaluate((node) => {
      const range = document.createRange(), selection = window.getSelection();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await detail.keyboard.insertText("8");
    const editedHeading = heading.replace("4/4", "4/8");
    await detail.waitForFunction((expected) =>
      JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text.includes(expected), editedHeading);
    await check(input, editedHeading, "4/8");
    await input.evaluate((node) => {
      const range = document.createRange(), selection = window.getSelection();
      range.selectNodeContents(node);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await detail.keyboard.insertText(" more");
    await detail.waitForFunction((expected) =>
      JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text.includes(expected), `${editedHeading} more`);
    const bar = detail.locator('#lyrics [data-line="2"]');
    assert.equal(await bar.locator(".formatted-display .time-signature").textContent(), "6/8");
    assert.equal(await bar.locator(".formatted-display").textContent(), "| 6/8 G/B |");
    const barInput = bar.locator(".lyric-input");
    await barInput.focus();
    await barInput.locator(".numerator").evaluate((node) => {
      const range = document.createRange(), selection = window.getSelection();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await detail.keyboard.press("Backspace");
    assert.equal(await bar.locator("textarea.lyric-input").inputValue(), "| /8 G/B |");
    await detail.keyboard.insertText("6");
    assert.equal(await bar.locator(".formatted-display .time-signature").textContent(), "6/8");
    await detail.reload();
    assert.equal(await detail.locator('#lyrics [data-line="1"] .formatted-display').textContent(), `${editedHeading} more`);
    await detail.waitForFunction(() => document.querySelectorAll("#printPages .time-signature").length >= 2);
    await detail.emulateMedia({ media: "print" });
    await check(detail.locator('.print-page [data-line="1"] .formatted-display'), `${editedHeading} more`, "4/8");
  });

  await t.test("bar notation stays in one field and Enter splits it within the section", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    const barLine = "(Piano line) | Amaj7 / / / | F#m7 / / / | Esus / E / |";
    const splitAt = barLine.indexOf("F#m7");
    const firstLine = barLine.slice(0, splitAt);
    const secondLine = barLine.slice(splitAt);
    await detail.addInitScript((text) => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: `Song (C)\nInterlude:\n${text}`,
      chords: {}, pauses: {}, extras: {}
    })), barLine);
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    const input = detail.locator("#lyrics .bar-line .lyric-input");
    await input.waitFor();
    assert.equal(await input.count(), 1);
    assert.equal(await detail.locator("#lyrics .bar-line .chord-input").count(), 0);
    await input.evaluate((field, caret) => {
      field.focus();
      field.setSelectionRange(caret, caret);
    }, splitAt);
    await input.press("Enter");
    await detail.waitForFunction((expected) =>
      JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text === expected,
    `Song (C)\nInterlude:\n${firstLine}\n${secondLine}`);
    assert.equal(await detail.locator("#songList .song-card").count(), 1);
    assert.equal(await detail.locator("#lyrics .bar-line").count(), 2);
    assert.deepEqual(await detail.locator("#lyrics .bar-line textarea").evaluateAll((fields) =>
      fields.map((field) => field.value)), [firstLine, secondLine]);
    await detail.waitForFunction(() => document.querySelectorAll("#printPages .bar-line .print-text").length === 2);
  });

  await t.test("print pages survive print media hiding the editor", async () => {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const prepared = await page.locator("#printPages").evaluate((pages) => {
      const rect = pages.firstElementChild.querySelector(".print-row-clip").getBoundingClientRect();
      window.preparedPrintPage = pages.firstElementChild;
      window.dispatchEvent(new Event("beforeprint"));
      return {
        offscreen: rect.right < 0,
        laidOut: rect.width > 0 && rect.height > 0,
        unchanged: pages.firstElementChild === window.preparedPrintPage,
        inert: pages.inert
      };
    });
    assert.deepEqual(prepared, { offscreen: true, laidOut: true, unchanged: true, inert: true });
    await page.emulateMedia({ media: "print" });
    await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
    assert.equal(await page.locator(".print-page").count(), 2);
    assert.equal(await page.locator("#lyrics").evaluate((el) => el.getBoundingClientRect().width), 0);
    assert.equal(await page.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(255, 255, 255)");
    const printGeometry = await page.locator(".print-page").evaluateAll((pages) => pages.map((item) => {
      const sheet = item.getBoundingClientRect();
      const content = item.querySelector(".lyrics-wrap").getBoundingClientRect();
      return { width: sheet.width, height: sheet.height, left: content.left - sheet.left, top: content.top - sheet.top };
    }));
    for (const sheet of printGeometry) {
      assert.deepEqual(sheet, { width: 720, height: 1, left: 0, top: 0 });
    }
    if ((process.env.CHORDS_BROWSER || "chromium") === "chromium") {
      for (const inches of [0, .25, .5, .75]) {
        const margin = Object.fromEntries(["top", "right", "bottom", "left"].map((side) => [side, `${inches}in`]));
        const pdf = await page.pdf({ format: "Letter", preferCSSPageSize: true, margin });
        const pageTree = pdf.toString("latin1").match(/\/Type\s*\/Pages\s*\/Count\s+(\d+)/);
        assert.ok(pageTree, "PDF page tree is present");
        assert.equal(Number(pageTree[1]), 2, `two sheets should print on two pages with ${inches}in margins`);
      }
    }
    const output = await page.locator(".print-page").evaluateAll((pages) => pages.map((item) => ({
      values: [...item.querySelectorAll(".print-text")].map((text) => text.textContent),
      editable: item.querySelectorAll("input, textarea, [contenteditable]").length
    })));
    assert.ok(output.every((item) => item.editable === 0));
    assert.ok(output[0].values.includes("Bravo"));
    assert.ok(output[0].values.includes("G"));
    assert.ok(output[1].values.includes("Alpha"));
    assert.ok(!output[0].values.includes("Alpha"));
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    assert.equal(await page.locator(".print-page").count(), 2);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => document.querySelector("#printPages").firstElementChild === window.preparedPrintPage), true);
    await page.emulateMedia({ media: "screen" });
  });

  await t.test("editing updates saved and printable content", async () => {
    const lyric = page.getByRole("textbox", { name: "Lyric Bravo" }).first();
    await lyric.fill("Bravely");
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text.includes("Bravely"));
    await page.getByRole("textbox", { name: "Chord above Bravely" }).fill("Am");
    await page.waitForFunction(() => [...document.querySelectorAll(".print-page .print-text")].some((text) => text.textContent === "Bravely"));
    await page.waitForFunction(() => [...document.querySelectorAll(".print-page .print-text")].some((text) => text.textContent === "Am"));
    await page.getByRole("button", { name: "Print / PDF" }).click();
    assert.ok(await page.evaluate(() => window.printSnapshots[0][0].includes("Bravely")));
  });

  await t.test("word typing preserves inputs and shifts later chord and lyric positions", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => {
      const text = "First (C)\nAlpha beta\nIntro: Piano\nSecond (G)\nBravo";
      localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
        text,
        chords: { [text.indexOf("Alpha")]: "C", [text.indexOf("beta")]: "G", [text.indexOf("Bravo")]: "D" },
        pauses: { [text.indexOf("Alpha") + 5]: ["F"] },
        extras: { [text.indexOf("\nIntro")]: ["Am"] }
      }));
    });
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    const alpha = detail.locator('#lyrics [data-line="1"] .word .lyric-input').first();
    await alpha.evaluate((input) => { window.originalWord = input; });
    await alpha.fill("Alphabet");
    assert.equal(await detail.evaluate(() => window.originalWord === document.querySelector('#lyrics [data-line="1"] .word .lyric-input')), true);
    await detail.locator('#lyrics [data-line="1"] .word .chord-input').nth(1).fill("Em");
    await detail.locator('#lyrics [data-line="1"] .pause-group').nth(1).locator(".chord-input").first().fill("A");
    await detail.locator('#lyrics [data-line="1"] .extra-chord .chord-input').fill("Bm");
    let saved = await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")));
    assert.equal(saved.text, "First (C)\nAlphabet beta\nIntro: Piano\nSecond (G)\nBravo");
    assert.deepEqual(saved.chords, {
      [saved.text.indexOf("Alphabet")]: "C", [saved.text.indexOf("beta")]: "Em", [saved.text.indexOf("Bravo")]: "D"
    });
    assert.deepEqual(saved.pauses, { [saved.text.indexOf("Alphabet") + 8]: ["A"] });
    assert.deepEqual(saved.extras, { [saved.text.indexOf("\nIntro")]: ["Bm"] });
    await alpha.fill("A");
    saved = await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")));
    assert.equal(saved.chords[saved.text.indexOf("beta")], "Em");
    assert.deepEqual(saved.pauses, { [saved.text.indexOf("A beta") + 1]: ["A"] });
    assert.deepEqual(saved.extras, { [saved.text.indexOf("\nIntro")]: ["Bm"] });
    await detail.locator('#lyrics [data-line="2"] .lyric-input').fill("Intro: Keys");
    saved = await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")));
    assert.ok(saved.text.includes("Intro: Keys\nSecond (G)\nBravo"));
    assert.equal(saved.chords[saved.text.indexOf("Bravo")], "D");
    await detail.locator('#lyrics [data-line="4"] .word .lyric-input').fill("Verse");
    assert.ok((await detail.locator('#lyrics [data-line="4"]').getAttribute("class")).includes("section-cue"));
    assert.equal(await detail.locator('#lyrics [data-line="4"] .chord-input').count(), 0);
  });

  await t.test("structural edits keep songs positioned until pages are rebuilt", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "First (C)\nAlpha\nSecond (G)\nBravo", chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 2);
    await detail.locator('#paperStack > .paper-page').nth(1)
      .locator('.page-snapshot [data-line="3"] .word .lyric-input').click();
    const positions = await detail.locator('#lyrics [data-line="3"] .word .lyric-input').evaluate((input) => {
      const state = () => ({
        groups: [...document.querySelectorAll("#lyrics > .lyrics")].map((group) => ({
          left: group.style.left, pageStart: group.dataset.pageStart
        })),
        transform: document.querySelector("#lyrics").style.transform
      });
      const before = state();
      input.value = "Bra-vo";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return { before, after: state() };
    });
    assert.notEqual(positions.before.groups[1].left, "0px");
    assert.deepEqual(positions.after, positions.before);
    await detail.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await detail.locator('#lyrics [data-line="3"] .word').count(), 2);
    await detail.waitForFunction(() => [...document.querySelectorAll('#printPages [data-line="3"] .lyric-input.print-text')]
      .map((item) => item.textContent).join("") === "Bra-vo");
  });

  await t.test("structural edits keep manual page breaks in place during rebuild", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "Song (C)\nAlpha\n\f\nBravo", chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.waitForFunction(() => document.querySelectorAll("#paperStack > .paper-page").length === 2);
    await detail.locator('#paperStack > .paper-page').nth(1)
      .locator('.page-snapshot [data-line="3"] .word .lyric-input').click();
    const positions = await detail.locator('#lyrics [data-line="3"] .word .lyric-input').evaluate((input) => {
      const before = input.getBoundingClientRect().left;
      input.value = "Bra-vo";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return {
        before,
        after: document.querySelector('#lyrics [data-line="3"] .word .lyric-input').getBoundingClientRect().left
      };
    });
    assert.ok(Math.abs(positions.after - positions.before) < 1, JSON.stringify(positions));
  });

  await t.test("clearing a song immediately after typing uses its current boundaries", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "First (C)\nAlpha\nSecond (G)\nBravo", chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 2);
    detail.once("dialog", (dialog) => dialog.accept());
    await detail.evaluate(() => {
      const input = document.querySelector('#lyrics [data-line="1"] .word .lyric-input');
      input.value = "Alphabet";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector('#songList .song-card[data-song="1"] [data-action="song-clear"]').click();
    });
    assert.equal(await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text),
      "First (C)\nAlphabet\n");
  });

  await t.test("printing flushes pending typing even when print media hides the editor", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "Song (C)\nAlpha", chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.waitForFunction(() => document.querySelectorAll("#printPages .print-row-clip").length === 2);
    await detail.emulateMedia({ media: "print" });
    await detail.evaluate(() => {
      const input = document.querySelector('#lyrics [data-line="1"] .word .lyric-input');
      input.value = "Alphabet";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      window.dispatchEvent(new Event("beforeprint"));
    });
    assert.ok((await detail.locator("#printPages").textContent()).includes("Alphabet"));
    assert.equal(await detail.locator(".sheet").isVisible(), false);
  });

  await t.test("printing includes pending edits", async () => {
    await page.evaluate(() => {
      const input = document.querySelector('#lyrics .chord-input[aria-label="Chord above Bravely"]');
      input.value = "Dm";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#printSheet").click();
    });
    const snapshot = await page.evaluate(() => window.printSnapshots[1]);
    assert.equal(snapshot.length, 2);
    assert.ok(snapshot[0].includes("Dm"));
    assert.ok(snapshot[0].includes("Bravely"));
    assert.ok(snapshot[1].includes("Alpha"));
  });

  await t.test("print button and keyboard shortcut use the same prepared pages", async () => {
    await page.locator('#lyrics .chord-input[aria-label="Chord above Bravely"]').focus();
    await page.keyboard.press("Control+p");
    await page.keyboard.press("Meta+p");
    await page.getByRole("button", { name: "Print / PDF" }).click();
    const snapshots = await page.evaluate(() => window.printSnapshots.slice(2));
    assert.equal(snapshots.length, 3);
    assert.deepEqual(snapshots[0], snapshots[1]);
    assert.deepEqual(snapshots[0], snapshots[2]);
    assert.ok(snapshots[0].flat().includes("Dm"));
  });

  await t.test("print names match JSON exports and follow title edits", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => {
      localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
        text: "One / Song (C) extra\nWords\n\f\nTwo (G)\nOther\n\f\nOne / Song (C)",
        chords: {}, pauses: {}, extras: {}
      }));
      window.printTitles = [];
      window.print = () => window.printTitles.push(document.title);
    });
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    const name = "One Song (C) - Two (G)";
    assert.equal(await detail.title(), name);
    const download = detail.waitForEvent("download");
    await detail.getByRole("button", { name: "Export Json" }).click();
    assert.equal((await download).suggestedFilename(), `${name}.chords.json`);
    await detail.getByRole("button", { name: "Print / PDF" }).click();
    await detail.keyboard.press("Control+p");
    await detail.keyboard.press("Meta+p");
    assert.deepEqual(await detail.evaluate(() => window.printTitles), [name, name, name]);
    await detail.getByRole("textbox", { name: "Lyric line" }).first().fill("Updated (D)");
    assert.equal(await detail.title(), "Updated (D) - Two (G) - One Song (C)");
    await detail.keyboard.press("Control+z");
    assert.equal(await detail.title(), name);
    detail.once("dialog", (dialog) => dialog.accept());
    await detail.getByRole("button", { name: "Clear Sheet" }).click();
    assert.equal(await detail.title(), "chord-sheet");
    await detail.getByRole("button", { name: "Print / PDF" }).click();
    assert.equal(await detail.evaluate(() => window.printTitles.at(-1)), "chord-sheet");
  });

  await t.test("export preserves edited lyrics and chords", async () => {
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export Json" }).click();
    const data = JSON.parse(await fs.readFile(await (await download).path(), "utf8"));
    assert.ok(data.text.includes("Bravely"));
    assert.ok(Object.values(data.chords).includes("Dm"));
  });

  await t.test("sample import can be undone", async () => {
    await page.locator(".help summary").click();
    await page.getByRole("button", { name: /Import .It Is Well/ }).click();
    await page.getByRole("button", { name: "Replace", exact: true }).click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text.includes("It Is Well"));
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForFunction(() => document.querySelector("#songList .song-title")?.textContent.includes("It Is Well"));
    await page.keyboard.press("Control+z");
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text.includes("Bravely"));
  });

  await t.test("time signatures display as fractions in the editor and print", async (t) => {
    const sample = JSON.parse(await fs.readFile(path.join(root, "It Is Well With My Soul (C).chords.json"), "utf8"));
    const detail = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => detail.close());
    await detail.addInitScript((sheet) => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify(sheet)), sample);
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.waitForSelector("#printPages .intro .formatted-display", { state: "attached" });
    const intro = sample.text.split("\n").find((line) => line.startsWith("Intro:"));
    for (const media of ["screen", "print"]) {
      await detail.emulateMedia({ media });
      const display = detail.locator(media === "screen" ? "#lyrics .intro .formatted-display" : ".print-page .intro .formatted-display").first();
      assert.equal(await display.textContent(), intro);
      assert.ok(intro.includes("4/4"));
      assert.equal(await display.locator("strong").textContent(), "Intro:");
      assert.equal(await display.locator(".time-signature").count(), 1);
      assert.equal(await display.locator(".time-signature").textContent(), "4/4");
      assert.equal(await display.evaluate((element) => getComputedStyle(element).visibility), "visible");
    }
  });

  await t.test("a break in the second column starts the next page", async () => {
    await page.evaluate(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: `${Array.from({ length: 28 }, (_, i) => `Line ${i}`).join("\n")}\n\f\nNext page`,
      chords: {}, pauses: {}, extras: {}
    })));
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll("#paperStack > .paper-page").length === 2);
    assert.equal(await page.locator(".print-page").count(), 2);
    assert.equal(await page.locator("#lyrics .page-break-extra").count(), 0);
  });

  await t.test("printed rows match both editor columns on Letter paper", async () => {
    await page.evaluate(() => {
      const text = Array.from({ length: 32 }, (_, i) => `Line ${i}`).join("\n");
      localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
        text, chords: { 0: "Am", [text.indexOf("Line 25")]: "G" }, pauses: {}, extras: {}
      }));
    });
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll("#printPages .print-row-clip").length === 32);
    const screen = await page.locator("#lyrics").evaluate((lyrics) => {
      const base = lyrics.getBoundingClientRect();
      return [...lyrics.querySelectorAll(".lyric-line:not(.virtual-line)")].map((row) => {
        const rect = row.getBoundingClientRect();
        const fields = [...row.querySelectorAll(".chord-input, .lyric-input")].map((field) => {
          const box = field.getBoundingClientRect();
          return { x: box.x - rect.x, y: box.y - rect.y, width: box.width, height: box.height, font: getComputedStyle(field).font };
        });
        return { x: rect.x - base.x, y: rect.y - base.y, width: rect.width, height: rect.height, fields };
      });
    });
    assert.ok(screen.some((row) => row.x > 300), "fixture must occupy the second column");
    await page.emulateMedia({ media: "print" });
    const printWidth = await page.locator(".print-page").first().evaluate((sheet) => ({
      width: sheet.clientWidth, overflow: sheet.scrollWidth
    }));
    assert.deepEqual(printWidth, { width: 720, overflow: 720 }, "row overhang must not widen the printable page");
    const printed = await page.locator(".print-page").first().evaluate((sheet) => {
      const wrap = sheet.querySelector(".lyrics-wrap").getBoundingClientRect();
      return [...sheet.querySelectorAll(".print-row-clip")].map((clip) => {
        const row = clip.firstElementChild, rect = row.getBoundingClientRect();
        const fields = [...row.querySelectorAll(".chord-input, .lyric-input")].map((field) => {
          const box = field.getBoundingClientRect();
          return { x: box.x - rect.x, y: box.y - rect.y, width: box.width, height: box.height, font: getComputedStyle(field).font };
        });
        return { x: rect.x - wrap.x, y: rect.y - wrap.y, width: rect.width, height: clip.getBoundingClientRect().height, fields };
      });
    });
    assert.equal(printed.length, screen.length);
    screen.forEach((row, i) => {
      for (const key of ["x", "y", "width", "height"]) {
        assert.ok(Math.abs(printed[i][key] - row[key]) < 1, `line ${i} ${key}: ${printed[i][key]} vs ${row[key]}`);
      }
      assert.equal(printed[i].fields.length, row.fields.length);
      row.fields.forEach((field, j) => {
        assert.equal(printed[i].fields[j].font, field.font, `line ${i} field ${j} font`);
        for (const key of ["x", "y", "width", "height"]) {
          assert.ok(Math.abs(printed[i].fields[j][key] - field[key]) < 1, `line ${i} field ${j} ${key}`);
        }
      });
    });
    const dimensions = await page.locator(".print-page .lyrics-wrap").first().boundingBox();
    assert.ok(Math.abs(dimensions.width - 720) < 1 && dimensions.height === 0);
    await page.emulateMedia({ media: "screen" });
  });

  await t.test("a line split between columns retains its print fragments", async () => {
    await page.evaluate(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: `Title (C)\nVerse ${Array.from({ length: 300 }, (_, i) => `token${i}`).join(" ")}\nAfter`,
      chords: {}, pauses: {}, extras: {}
    })));
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#printPages .print-row-clip [data-line="1"]').length > 1);
    const fragments = await page.locator('#lyrics [data-line="1"]').evaluate((row) =>
      [...row.getClientRects()].map((rect) => rect.height));
    const copies = await page.locator('#printPages .print-row-clip [data-line="1"]').evaluateAll((rows) =>
      rows.map((row) => ({ top: parseFloat(row.style.top), value: row.querySelector(".print-text.lyric-input").textContent })));
    assert.equal(copies.length, fragments.length);
    let offset = 0;
    copies.forEach((copy, i) => {
      assert.ok(Math.abs(copy.top + offset) < 1);
      assert.ok(copy.value.includes("token299"));
      offset += fragments[i];
    });
  });

  assert.deepEqual(errors, []);
});
