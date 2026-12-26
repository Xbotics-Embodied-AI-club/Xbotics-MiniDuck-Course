// 只做版面：没有脚本时页面照样能读，视频用浏览器自带的控制条。
document.addEventListener("DOMContentLoaded", () => {
  const article = document.querySelector(".bd-article");
  if (!article) return;
  const word = (text) => {
    const span = document.createElement("span");
    span.className = "is-word";
    span.textContent = text;
    return span;
  };

  // 视频没播放时只显示封面和播放键，点了再出控制条：自带的控制条会压暗封面下半截
  for (const video of article.querySelectorAll("video[poster][controls]")) {
    const player = document.createElement("div"), play = document.createElement("button");
    player.className = "duck-player";
    play.className = "duck-play";
    play.type = "button";
    play.setAttribute("aria-label", `播放${video.getAttribute("aria-label") || "视频"}`);
    video.before(player);
    player.append(video, play);
    video.controls = false;
    play.addEventListener("click", () => {
      play.remove();
      video.controls = true;
      video.focus();
      video.play().catch(() => {});   // 浏览器放不了时，自带的控制条会显示原因
    });
  }

  // 窄屏把表格的一行排成一块，每格前面要写列名；空的和只有「—」的格子标出来，窄屏不显示
  for (const table of article.querySelectorAll(".duck-stack table")) {
    const names = [...table.querySelectorAll("thead th")].map((th) => th.textContent.trim());
    for (const row of table.querySelectorAll("tbody tr"))
      [...row.cells].forEach((cell, i) => {
        cell.dataset.label = names[i];
        cell.classList.toggle("is-none", ["", "—"].includes(cell.textContent.trim()));
      });
  }

  // 正文里很长的文件名、网址才允许从中间断开
  for (const part of article.querySelectorAll("code.literal .pre"))
    part.classList.toggle("is-long", part.textContent.length > 30);

  // 命令换行时，参数名、文件名和目录名整个移到下一行，不从中间断开
  for (const code of article.querySelectorAll(".duck-wrap-code pre")) {
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT), texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    for (const text of texts) {
      if (!/[-/]/.test(text.data)) continue;
      const words = text.data.split(/(\s+)/).flatMap((token) => (/[-/]/.test(token) ? token.match(/[^/]*\/+|[^/]+/g) : [token]));
      text.replaceWith(...words.map((part) => (part.trim() ? word(part) : part)));
    }
  }

  // 翻页标题在空格处换行，不拆开词；序号和「·」跟着后面的词走
  for (const title of document.querySelectorAll(".prev-next-title"))
    title.replaceChildren(...title.textContent.match(/(?:[\w·]{1,2}\s+)*\S+/g).flatMap((part) => [word(part), " "]));
});
