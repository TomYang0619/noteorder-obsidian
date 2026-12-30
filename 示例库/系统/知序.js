const { vault, workspace } = dv.app;
const monthPath = /^月记\/(\d{4})\/\1\.(0[1-9]|1[0-2])月度记录\.md$/;
const root = dv.container.createDiv("noteorder");

function dayKey(day) {
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()]
    .map(part => String(part).padStart(2, "0")).join("-");
}

function dateSections(text) {
  const sections = [];
  let offset = 0;
  let fence;
  for (const line of text.split("\n")) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (marker && !fence) fence = marker[1];
    else if (marker && marker[1][0] === fence[0] &&
             marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
    else if (!fence) {
      const heading = line.match(/^## (\d{4}-\d{2}-\d{2})(?:\s.*)?$/);
      if (heading) sections.push({ key: heading[1], title: line.slice(3).trim(), offset });
    }
    offset += line.length + 1;
  }
  return sections;
}

const fileAt = path => vault.getAbstractFileByPath(path);
async function readTemplate(name) {
  const file = fileAt("模板/" + name + ".md");
  if (!file) throw Error("找不到模板 " + name);
  return vault.read(file);
}

async function openDay(day) {
  const key = dayKey(day);
  const [year, month] = key.split("-");
  const folder = "月记/" + year;
  const path = folder + "/" + year + "." + month + "月度记录.md";
  const title = key + " 星期" + "日一二三四五六"[day.getDay()];
  let file = fileAt(path);
  let target = file && dateSections(await vault.read(file)).find(section => section.key === key);

  if (!target) {
    const entry = (await readTemplate("每日记录")).replace("{{日期}}", title).trimEnd();
    if (dateSections(entry)[0]?.key !== key) throw Error("每日模板须以日期二级标题开头");
    if (!file) {
      const shell = await readTemplate("月度记录");
      if (!shell.includes("{{当天}}")) throw Error("月度模板缺少 {{当天}}");
      for (const directory of ["月记", folder]) {
        if (!fileAt(directory)) {
          try { await vault.createFolder(directory); }
          catch (error) { if (!fileAt(directory)) throw error; }
        }
      }
      const content = shell.replace("{{月份}}", year + "年" + month + "月").replace("{{当天}}", entry);
      try { file = await vault.create(path, content); }
      catch (error) { file = fileAt(path); if (!file) throw error; }
    }
    await vault.process(file, source => {
      const sections = dateSections(source);
      target = sections.find(section => section.key === key);
      if (target) return source;
      const offset = sections.find(section => section.key < key)?.offset ?? source.length;
      target = { title };
      return source.slice(0, offset).trimEnd() + "\n\n" + entry + "\n\n" + source.slice(offset);
    });
  }
  await workspace.openLinkText(path + "#" + target.title, dv.currentFilePath);
}

function calendar() {
  const today = new Date();
  let month = new Date(today.getFullYear(), today.getMonth(), 1);
  const bar = root.createDiv("noteorder-bar");
  const previous = bar.createEl("button", { text: "‹ 上月" });
  const current = bar.createEl("button", { text: "本月" });
  const next = bar.createEl("button", { text: "下月 ›" });
  const title = root.createEl("h2");
  const status = root.createEl("p");
  status.setAttribute("role", "status");
  const grid = root.createDiv("noteorder-calendar");
  let busy = false;

  function draw() {
    const year = month.getFullYear();
    const index = month.getMonth();
    const prefix = dayKey(month).slice(0, 7);
    const file = fileAt("月记/" + year + "/" + prefix.replace("-", ".") + "月度记录.md");
    const headings = file ? dv.app.metadataCache.getFileCache(file)?.headings ?? [] : [];
    const recorded = new Set(headings.filter(h => h.level === 2).map(h => h.heading.slice(0, 10)));
    title.setText(year + " 年 " + (index + 1) + " 月");
    grid.empty();
    for (const weekday of "一二三四五六日") grid.createSpan({ text: weekday });
    for (let i = 0; i < (month.getDay() + 6) % 7; i++) grid.createSpan();
    for (let i = 1; i <= new Date(year, index + 1, 0).getDate(); i++) {
      const date = new Date(year, index, i);
      const key = dayKey(date);
      const button = grid.createEl("button", { text: String(i) + (recorded.has(key) ? " ·" : "") });
      button.setAttribute("aria-label", key + (recorded.has(key) ? " 已有记录" : " 创建或打开记录"));
      if (key === dayKey(today)) button.addClass("noteorder-today");
      button.onclick = async () => {
        if (busy) return;
        busy = true;
        button.disabled = true;
        status.setText("");
        try { await openDay(date); }
        catch (error) { status.setText(error.message); }
        finally { busy = false; button.disabled = false; }
      };
    }
  }
  previous.onclick = () => { month = new Date(month.getFullYear(), month.getMonth() - 1); draw(); };
  next.onclick = () => { month = new Date(month.getFullYear(), month.getMonth() + 1); draw(); };
  current.onclick = () => { month = new Date(today.getFullYear(), today.getMonth(), 1); draw(); };
  draw();
}

async function tasks(monthly) {
  const current = dv.current();
  const pages = monthly ? [current] : [current, ...dv.pages('"月记"')
    .where(page => monthPath.test(page.file.path)).sort(page => page.file.name, "desc")];
  const sources = pages.map(page => ({
    page,
    items: Array.from(page.file.tasks).filter(task => task.text.trim() && [" ", "x", "X"].includes(task.status))
  }));
  const items = sources.flatMap(source => source.items);
  const pending = items.filter(task => task.status === " ").length;
  const completed = items.length - pending;
  if (!monthly) root.createEl("p", { text: "待办 " + pending + " · 已完成 " + completed });
  const snapshots = new Map();

  async function list(parent, complete) {
    for (const {page, items} of sources) {
      const selected = items.filter(task => (task.status !== " ") === complete);
      if (!selected.length) continue;
      const file = fileAt(page.file.path);
      if (!file) continue;
      if (!monthly) {
        const label = parent.createEl("h3");
        dv.el("span", page.file.link, { container: label });
      }
      if (!snapshots.has(file)) snapshots.set(file, await vault.cachedRead(file));
      for (const task of selected) {
        const row = parent.createDiv("noteorder-task");
        const check = row.createEl("input", { type: "checkbox" });
        check.checked = complete;
        check.setAttribute("aria-label", complete ? "撤销完成" : "标记完成");
        dv.el("span", task.text, { container: row });
        const remove = row.createEl("button", { text: "删除" });
        const message = row.createSpan("noteorder-status");
        message.setAttribute("role", "status");

        async function write(deleting) {
          check.disabled = remove.disabled = true;
          try {
            await vault.process(file, source => {
              if (source !== snapshots.get(file) || file.path !== task.path) {
                throw Error("原文已变化，等待列表刷新后重试。");
              }
              const eol = source.includes("\r\n") ? "\r\n" : "\n";
              const lines = source.split(eol);
              const line = lines[task.line];
              const match = line?.match(/^([ \t]*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s*)(.*)$/);
              const withoutBlock = text => text.trim().replace(/\s+\^[\w-]+$/, "");
              if (!match || match[2] !== task.status ||
                  withoutBlock(match[4]) !== withoutBlock(task.text.split("\n")[0])) {
                throw Error("任务位置或内容已变化，请在原文操作。");
              }
              if (deleting) {
                const next = lines.slice(task.line + 1).find(text => text.trim());
                const indent = text => (text.match(/^[ \t]*/)?.[0] ?? "").replaceAll("\t", "    ").length;
                if (task.children?.length || task.lineCount > 1 ||
                    (next && indent(next) > indent(line))) {
                  throw Error("任务有附属内容，请在原文处理。");
                }
                lines.splice(task.line, 1);
              } else {
                lines[task.line] = match[1] + (complete ? " " : "x") + match[3] + match[4];
              }
              return lines.join(eol);
            });
            row.remove();
          } catch (error) {
            check.checked = complete;
            check.disabled = remove.disabled = false;
            message.setText(error.message);
          }
        }
        check.onchange = () => write(false);
        remove.onclick = () => {
          if (remove.textContent === "确认删除") return write(true);
          remove.setText("确认删除");
          message.empty();
          message.createEl("button", { text: "取消" }).onclick = () => {
            remove.setText("删除");
            message.empty();
          };
        };
      }
    }
  }
  await list(root, false);
  if (!pending) root.createEl("p", { text: "暂无未完成事项。" });
  const history = root.createEl("details");
  history.createEl("summary", { text: "已完成 · " + completed });
  await list(history, true);
  if (!monthly) {
    const stats = root.createEl("details");
    stats.createEl("summary", { text: "月记统计" });
    const rows = sources.slice(1).filter(source => source.items.length);
    for (const {page, items} of rows) {
      const open = items.filter(task => task.status === " ").length;
      const line = stats.createEl("p");
      dv.el("span", page.file.link, { container: line });
      line.appendText("　待办 " + open + " · 已完成 " + (items.length - open));
    }
    if (!rows.length) stats.createEl("p", { text: "月记中暂无事项。" });
  }
}

if (input.mode === "calendar") calendar();
else await tasks(input.mode === "monthly");
