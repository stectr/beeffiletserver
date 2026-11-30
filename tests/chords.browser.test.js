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
    await page.waitForFunction(() => document.querySelectorAll(".page-card").length === 2, null, { timeout: 5000 });
  } catch (error) {
    const layout = await page.locator("#lyrics").evaluate((el) => ({
      width: el.scrollWidth, rect: el.getBoundingClientRect().toJSON(),
      rows: [...el.children].map((row) => ({ name: row.className, rect: row.getBoundingClientRect().toJSON() }))
    }));
    throw new Error(`Page previews did not appear: ${JSON.stringify(errors)}; layout=${JSON.stringify(layout)}`, { cause: error });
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
    await songs.nth(0).getByRole("button", { name: "Double column" }).click();
    await detail.waitForFunction(() =>
      JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).songLayouts[0].columns === 1 &&
      document.querySelectorAll(".page-card").length === 3);
    assert.equal(await songs.nth(0).locator(".song-page-label").textContent(), "Pages 1-2");
    assert.equal(await songs.nth(1).locator(".song-page-label").textContent(), "Page 3");
    assert.deepEqual(await songs.evaluateAll((items) => items.map((item) =>
      [...item.querySelectorAll(".page-card")].map((page) => Number(page.dataset.page)))), [[0, 1], [2]]);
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
    assert.deepEqual(await detail.locator("#songList .song-card .page-card").evaluateAll((pages) =>
      pages.map((page) => Number(page.dataset.page))), [0]);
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
    const songs = detail.locator("#songList .song-card");
    assert.deepEqual(await detail.locator("#lyrics > .lyrics").evaluateAll((groups) =>
      groups.map((group) => group.dataset.columns)), ["1", "2"]);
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
      await detail.locator("#songList .song-card").nth(index).locator('[data-action="song-clear"]').click();
      await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 2);
      const saved = await detail.evaluate(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")));
      assert.equal(await detail.locator(".page-card").count(), 2, `clearing song ${index + 1} left blank pages`);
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

  await t.test("sidebar groups pages by song and stays inset while scrolling", async (t) => {
    const detail = await browser.newPage({ viewport: { width: 1280, height: 500 } });
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "Prelude text\nFirst (C)\nAlpha\nSecond (G)\nBravo", chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    const songs = detail.locator("#songList .song-card");
    await detail.waitForFunction(() => document.querySelectorAll("#songList .song-card").length === 3);
    assert.deepEqual(await songs.evaluateAll((items) => items.map((item) => ({
      title: item.querySelector(".song-title").textContent,
      pages: [...item.querySelectorAll(".page-card")].map((page) => Number(page.dataset.page))
    }))), [
      { title: "Untitled song", pages: [0] },
      { title: "First (C)", pages: [1] },
      { title: "Second (G)", pages: [2] }
    ]);
    const sidebar = detail.locator("#pageSidebar");
    const dimensions = await sidebar.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, height: element.clientHeight, content: element.scrollHeight };
    });
    assert.ok(dimensions.top >= 39 && dimensions.bottom <= 461, JSON.stringify(dimensions));
    assert.ok(dimensions.content > dimensions.height, "long sidebar should scroll within the inset");
    await sidebar.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await songs.nth(2).getByRole("button", { name: "Double column" }).click();
    await detail.waitForFunction(() => {
      const button = document.querySelector('#songList .song-card[data-song="2"] [data-action="song-layout"]');
      return button?.textContent === "Single column" && document.activeElement === button;
    });
    assert.ok(await sidebar.evaluate((element) => element.scrollTop > 0), "sidebar scroll should survive updates");
    assert.deepEqual(await songs.nth(2).locator(".page-card").evaluateAll((pages) =>
      pages.map((page) => Number(page.dataset.page))), [2]);
  });

  await t.test("an empty sheet still has a page preview", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "", chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.locator("#pageList .page-card").waitFor();
    assert.equal(await detail.locator("#pageList .page-card").count(), 1);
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
      const groups = await detail.locator("#songList .song-card").evaluateAll((songs) =>
        songs.map((song) => [...song.querySelectorAll(".page-thumbnail")].map((thumbnail) =>
          [...thumbnail.querySelectorAll(".lyrics")].map((group) => group.dataset.songIndex))));
      assert.deepEqual(groups, groups.map((pages, index) => pages.map(() => [String(index)])));
      const secondPage = Number(await detail.locator("#songList .song-card").nth(1).locator(".page-card").first().getAttribute("data-page"));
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

  await t.test("previews fit and page controls reorder the sheet", async () => {
    const size = await page.locator(".page-thumbnail .paper-page").first().boundingBox();
    assert.ok(Math.abs(size.width - 107.7) < 1, `preview width: ${size.width}`);
    await page.getByRole("button", { name: "Move page 2 up" }).click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text.startsWith("Second"));
    assert.equal(await page.locator(".page-card").count(), 2);
    await page.waitForFunction(() =>
      document.querySelector("#songList .song-title")?.textContent === "Second (G)");
    assert.deepEqual(await page.locator("#songList .song-card").evaluateAll((items) => items.map((item) => ({
      title: item.querySelector(".song-title").textContent,
      page: item.querySelector(".page-card").dataset.page
    }))), [{ title: "Second (G)", page: "0" }, { title: "First (C)", page: "1" }]);
    const source = await page.locator(".page-card").nth(1).boundingBox();
    const target = await page.locator(".page-card").nth(0).boundingBox();
    await page.mouse.move(source.x + source.width / 2, source.y + 30);
    await page.mouse.down();
    await page.mouse.move(source.x + source.width / 2, source.y + 45, { steps: 4 });
    await page.waitForTimeout(100);
    await page.mouse.move(target.x + target.width / 2, target.y + 30, { steps: 8 });
    await page.waitForTimeout(100);
    await page.mouse.up();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text.startsWith("First"));
    await page.getByRole("button", { name: "Move page 2 up" }).click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text.startsWith("Second"));
  });

  async function assertSidebarMatches() {
    await page.waitForFunction(() => {
      const titles = [...document.querySelectorAll(".page-thumbnail .lyric-line.key-line:not(.snapshot-placeholder)")];
      return titles.length > 0 && titles.every((row) =>
        document.querySelector(`#lyrics [data-line="${row.dataset.line}"]`)?.textContent === row.textContent);
    });
    const comparisons = await page.evaluate(() => {
      const live = document.querySelector("#lyrics"), base = live.getBoundingClientRect();
      return [...document.querySelectorAll(".page-thumbnail")].flatMap((thumbnail) => {
        const content = thumbnail.querySelector(".lyrics-host"), previewBase = content.getBoundingClientRect();
        return [...content.querySelectorAll(".lyric-line:not(.snapshot-placeholder):not(.page-break):not(.virtual-line)")].map((row) => {
          const original = live.querySelector(`[data-line="${row.dataset.line}"]`);
          const a = original.getBoundingClientRect(), b = row.getBoundingClientRect();
          const selector = ".word, .line-slot, .chord-input, .lyric-input, .formatted-display";
          const liveFields = [...original.querySelectorAll(selector)];
          const previewFields = [...row.querySelectorAll(selector)];
          return {
            line: row.dataset.line,
            page: thumbnail.closest(".page-card").dataset.page,
            liveFont: getComputedStyle(original).font,
            previewFont: getComputedStyle(row).font,
            liveAlign: getComputedStyle(original).textAlign,
            previewAlign: getComputedStyle(row).textAlign,
            liveX: a.x - base.x, liveY: a.y - base.y, liveHeight: a.height,
            previewX: (b.x - previewBase.x) / .132, previewY: (b.y - previewBase.y) / .132,
            previewHeight: b.height / .132,
            fields: previewFields.map((field, index) => {
              const first = liveFields[index].getBoundingClientRect(), second = field.getBoundingClientRect();
              return {
                liveX: first.x - base.x, liveY: first.y - base.y, liveWidth: first.width,
                previewX: (second.x - previewBase.x) / .132, previewY: (second.y - previewBase.y) / .132,
                previewWidth: second.width / .132
              };
            })
          };
        });
      });
    });
    assert.ok(comparisons.length > 0);
    for (const row of comparisons) {
      assert.equal(row.previewFont, row.liveFont, `line ${row.line} font`);
      assert.equal(row.previewAlign, row.liveAlign, `line ${row.line} alignment`);
      for (const axis of ["X", "Y", "Height"]) {
        assert.ok(Math.abs(row[`live${axis}`] - row[`preview${axis}`]) < 1,
          `line ${row.line} ${axis}: ${row[`live${axis}`]} vs ${row[`preview${axis}`]}`);
      }
      for (const field of row.fields) {
        for (const axis of ["X", "Y", "Width"]) {
          assert.ok(Math.abs(field[`live${axis}`] - field[`preview${axis}`]) < 1, `line ${row.line} field ${axis}`);
        }
      }
    }
  }

  await t.test("sidebar pages use the same layout as the editor", assertSidebarMatches);

  await t.test("previews stay reachable at narrow desktop widths", async () => {
    await page.setViewportSize({ width: 550, height: 900 });
    await page.locator("#paperStack").scrollIntoViewIfNeeded();
    const preview = page.locator(".page-thumbnail .paper-page").first();
    assert.ok(Math.abs((await preview.boundingBox()).width - 60) < 1);
    await page.getByRole("button", { name: "Go to page 2" }).scrollIntoViewIfNeeded();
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

  await t.test("structural edits keep songs positioned until previews are rebuilt", async (t) => {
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
    assert.deepEqual(await detail.locator('.page-thumbnail').nth(1)
      .locator('[data-line="3"] .word .lyric-size').allTextContents(), ["Bra-", "vo"]);
  });

  await t.test("structural edits keep manual page breaks in place during rebuild", async (t) => {
    const detail = await browser.newPage();
    t.after(() => detail.close());
    await detail.addInitScript(() => localStorage.setItem("worship-notes-sheet-v1", JSON.stringify({
      text: "Song (C)\nAlpha\n\f\nBravo", chords: {}, pauses: {}, extras: {}
    })));
    await detail.goto(`http://127.0.0.1:${server.address().port}/chords.html`);
    await detail.waitForFunction(() => document.querySelectorAll(".page-card").length === 2);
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
    await page.getByRole("button", { name: /Import .It Is Well/ }).click();
    await page.getByRole("button", { name: "Replace", exact: true }).click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("worship-notes-sheet-v1")).text.includes("It Is Well"));
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await assertSidebarMatches();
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
    await page.waitForFunction(() => document.querySelectorAll(".page-card").length === 2);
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
