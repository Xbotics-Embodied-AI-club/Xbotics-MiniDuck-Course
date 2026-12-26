// 站内搜索的中文部分，补上 Sphinx 9.1 缺的两处。

// 中文搜索脚本把词干函数写成 ChineseStemmer，却只带了 EnglishStemmer，整站搜索因此报错、没有结果。
// 中文不需要词干，英文词仍按英文处理。Sphinx 自己修好以后可以删掉这一段。
window.ChineseStemmer = function () {
  return new EnglishStemmer();
};

// 索引里存的是分好的词，查询却整串去比，「价值函数」这样的词一条也搜不到。splitQuery 是 Sphinx 留给各语言改写的接口：
// 照索引里已有的词，从左到右每次取最长的一个，「价值函数」拆成「价值」「函数」再查。
window.splitQuery = (query) => {
  const known = (word) => word in Search._index.terms || word in Search._index.titleterms;
  const cut = (text) => {
    const words = [];
    for (let i = 0; i < text.length;) {
      let n = Math.min(8, text.length - i);
      while (n > 1 && !known(text.slice(i, i + n))) n--;
      if (known(text.slice(i, i + n))) words.push(text.slice(i, i + n));
      i += n;
    }
    return words.length ? words : [text];
  };
  return query
    .split(/[^\p{Letter}\p{Number}_]+|(\p{Script=Han}+)/u)
    .filter(Boolean)
    .flatMap((part) => (/\p{Script=Han}/u.test(part) ? cut(part) : [part]));
};
