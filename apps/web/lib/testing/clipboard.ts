/**
 * 書式つきの貼り付けのテストで使う、クリップボードの中身の見本。
 * それぞれのソフトが text/html に入れる形（余計な入れ子・条件付きコメント・行の途中の改行）を残してある
 */

export interface ClipboardSample {
  html: string;
  text: string;
}

/** ブラウザーで技術の記事を選んでコピーしたもの。計算済みのスタイルが付き、リンクは絶対の URL になる */
export const ARTICLE: ClipboardSample = {
  html: `<meta charset='utf-8'><h2 id="setup" style="font-size: 24px; font-weight: 600;"><a href="https://tech.example/post#setup" title="この節へのリンク" style="color: inherit;">環境を整える</a><a class="hash-link" href="https://tech.example/post#setup">#</a></h2>
<p style="margin: 0px;">まず <a href="https://nodejs.example/ja" title="Node.js の公式サイト">Node.js</a> を入れます。<strong>注意：</strong>古い版では<strong><code>npm ci</code></strong> が動きません。</p>
<ul style="padding-left: 2em;">
  <li>設定は <code>config_file_path</code> に書く
    <ul><li>既定は <code>~/.app/config</code></li></ul>
  </li>
  <li><em>あとから</em>変えられる</li>
</ul>
<ol><li>取得する</li><li>起動する</li></ol>
<div class="highlight"><pre><code class="language-bash"><span class="hljs-comment"># 取得して起動する</span>
git clone https://git.example/app.git
<span class="hljs-built_in">cd</span> app &amp;&amp; npm start
</code></pre><button type="button" aria-label="コピー">コピー</button></div>
<blockquote><p>動いているものには触るな</p></blockquote>
<table><thead><tr><th>項目</th><th style="text-align: right;">値</th></tr></thead><tbody><tr><td>port</td><td>3000</td></tr><tr><td>a|b</td><td>1<br>2</td></tr></tbody></table>
<figure><img src="https://tech.example/img/flow.png" alt="処理の流れ" width="640"><figcaption>図 1</figcaption></figure>
<p>以前の<del>手順書</del>は<span style="font-weight: 700;">使わない</span>。</p>
<div style="display: none;">広告</div><script>alert(1)</script>`,
  text: `環境を整える#
まず Node.js を入れます。注意：古い版ではnpm ci が動きません。

設定は config_file_path に書く
既定は ~/.app/config
あとから変えられる
取得する
起動する
# 取得して起動する
git clone https://git.example/app.git
cd app && npm start
コピー
動いているものには触るな

項目\t値
port\t3000
a|b\t1
2
処理の流れ
図 1
以前の手順書は使わない。`,
};

/** Word でコピーしたもの。箇条書きは印の文字を持つ段落で、入れ子は mso-list の level だけが示す */
export const WORD: ClipboardSample = {
  html: `<html xmlns:v="urn:schemas-microsoft-com:vml"
xmlns:o="urn:schemas-microsoft-com:office:office"
xmlns:w="urn:schemas-microsoft-com:office:word"
xmlns="http://www.w3.org/TR/REC-html40">

<head>
<meta http-equiv=Content-Type content="text/html; charset=utf-8">
<meta name=ProgId content=Word.Document>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Normal</w:View></w:WordDocument></xml><![endif]-->
<style>
<!--
 /* Style Definitions */
 p.MsoNormal {margin:0mm; mso-pagination:widow-orphan;}
@list l0:level1 {mso-level-number-format:bullet;}
-->
</style>
<!--[if gte mso 10]><style>table.MsoNormalTable {font-size:10.5pt;}</style><![endif]-->
</head>

<body lang=JA style='tab-interval:42.0pt;word-wrap:break-word'>
<!--StartFragment-->

<h1><span style='font-family:"游ゴシック Light"'>障害の振り返り</span><span lang=EN-US><o:p></o:p></span></h1>

<p class=MsoNormal><span lang=EN-US><o:p>&nbsp;</o:p></span></p>

<p class=MsoNormal><span style='font-family:"游明朝",serif'>原因は<b>設定の漏れ。</b>影響は次のとおりで、復旧までに
およそ</span><span lang=EN-US>2</span><span style='font-family:"游明朝",serif'>時間かか
った。</span><span lang=EN-US><o:p></o:p></span></p>

<p class=MsoHeading2>影響した機能<o:p></o:p></p>

<p class=MsoListParagraph style='margin-left:21.0pt;mso-para-margin-left:0gd;
text-indent:-21.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span
lang=EN-US style='font-family:Wingdings;mso-fareast-font-family:Wingdings'><span
style='mso-list:Ignore'>l<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;
</span></span></span><![endif]>検索<span lang=EN-US><o:p></o:p></span></p>

<p class=MsoListParagraph style='margin-left:42.0pt;text-indent:-21.0pt;
mso-list:l0 level2 lfo1'><![if !supportLists]><span lang=EN-US
style='font-family:Symbol'><span style='mso-list:Ignore'>·<span
style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>全文検索<o:p></o:p></p>

<p class=MsoListParagraph style='margin-left:21.0pt;text-indent:-21.0pt;
mso-list:l0 level1 lfo1'><![if !supportLists]><span lang=EN-US
style='font-family:Wingdings'><span style='mso-list:Ignore'>l<span
style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp; </span></span></span><![endif]>通知<o:p></o:p></p>

<p class=MsoNormal>対応の順番<o:p></o:p></p>

<p class=MsoListParagraph style='margin-left:21.0pt;text-indent:-21.0pt;
mso-list:l1 level1 lfo2'><![if !supportLists]><span lang=EN-US><span
style='mso-list:Ignore'>1.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;
</span></span></span><![endif]>切り戻す<o:p></o:p></p>

<p class=MsoListParagraph style='margin-left:21.0pt;text-indent:-21.0pt;
mso-list:l1 level1 lfo2'><![if !supportLists]><span lang=EN-US><span
style='mso-list:Ignore'>2.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;
</span></span></span><![endif]><a href="https://wiki.example/runbook"><span lang=EN-US>手順書</span></a>を直す<o:p></o:p></p>

<table class=MsoTableGrid border=1 cellspacing=0 cellpadding=0
 style='border-collapse:collapse;border:none'>
 <tr style='mso-yfti-irow:0'>
  <td width=189 valign=top style='width:141.6pt'>
  <p class=MsoNormal><b>担当<o:p></o:p></b></p>
  </td>
  <td width=189 valign=top style='width:141.65pt'>
  <p class=MsoNormal><b>期限<o:p></o:p></b></p>
  </td>
 </tr>
 <tr style='mso-yfti-irow:1;mso-yfti-lastrow:yes'>
  <td width=189 valign=top style='width:141.6pt'>
  <p class=MsoNormal>山田<o:p></o:p></p>
  </td>
  <td width=189 valign=top style='width:141.65pt'>
  <p class=MsoNormal><span lang=EN-US>12/24</span><o:p></o:p></p>
  </td>
 </tr>
</table>

<p class=MsoNormal><span lang=EN-US><img width=300 height=200
src="file:///C:/Users/yamada/AppData/Local/Temp/msohtmlclip1/01/clip_image002.png" alt="構成図"
v:shapes="Picture_x0020_1"></span><s>旧版</s><o:p></o:p></p>

<!--EndFragment-->
</body>

</html>`,
  text: `障害の振り返り\r
\r
原因は設定の漏れ。影響は次のとおりで、復旧までにおよそ2時間かかった。\r
影響した機能\r
l\t検索\r
·\t全文検索\r
l\t通知\r
対応の順番\r
1.\t切り戻す\r
2.\t手順書を直す\r
担当\t期限\r
山田\t12/24\r
旧版\r
`,
};

/** Google ドキュメントでコピーしたもの。全体を太字でない b で包み、書式は span のスタイルだけで表す */
export const DOCS: ClipboardSample = {
  html: `<meta charset='utf-8'><meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-0a1b2c3d-7fff-1234-5678-9abcdef01234"><h2 dir="ltr" style="line-height:1.38;margin-top:18pt;margin-bottom:6pt;"><span style="font-size:16pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-weight:700;font-style:normal;text-decoration:none;vertical-align:baseline;white-space:pre-wrap;">会議のメモ</span></h2><p dir="ltr" style="line-height:1.38;"><span style="font-size:11pt;font-weight:400;font-style:normal;text-decoration:none;white-space:pre-wrap;">決めたことは</span><span style="font-size:11pt;font-weight:700;font-style:normal;text-decoration:none;white-space:pre-wrap;">「二段階で出す」</span><span style="font-size:11pt;font-weight:400;font-style:normal;text-decoration:none;white-space:pre-wrap;">です。</span><span style="font-size:11pt;font-weight:400;font-style:italic;text-decoration:none;white-space:pre-wrap;">仮の案</span><span style="font-size:11pt;font-weight:400;font-style:normal;text-decoration:none;white-space:pre-wrap;">と</span><span style="font-size:11pt;font-weight:400;font-style:normal;text-decoration:line-through;-webkit-text-decoration-skip:none;white-space:pre-wrap;">一括の案</span><span style="font-size:11pt;font-weight:400;font-style:normal;text-decoration:none;white-space:pre-wrap;">は捨てた。</span></p><br><ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li dir="ltr" style="list-style-type:disc;font-size:11pt;white-space:pre;" aria-level="1"><p dir="ltr" style="line-height:1.38;" role="presentation"><span style="font-size:11pt;font-weight:400;white-space:pre-wrap;">準備</span></p></li><ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li dir="ltr" style="list-style-type:circle;font-size:11pt;white-space:pre;" aria-level="2"><p dir="ltr" style="line-height:1.38;" role="presentation"><a href="https://docs.example/plan" style="text-decoration:none;"><span style="font-size:11pt;color:#1155cc;font-weight:400;text-decoration:underline;white-space:pre-wrap;">計画書</span></a><span style="font-size:11pt;font-weight:400;white-space:pre-wrap;">を読む</span></p></li></ul><li dir="ltr" style="list-style-type:disc;font-size:11pt;white-space:pre;" aria-level="1"><p dir="ltr" style="line-height:1.38;" role="presentation"><span style="font-size:11pt;font-weight:400;white-space:pre-wrap;">周知</span></p></li></ul></b><br class="Apple-interchange-newline">`,
  text: `会議のメモ
決めたことは「二段階で出す」です。仮の案と一括の案は捨てた。

準備
計画書を読む
周知`,
};

/**
 * Chromium が、選んだ所の HTML と一緒に text/html に入れる形に似せる。リンクと画像の URL を絶対にし、表示しない要素
 * （数式の annotation）を落とす
 */
export function copiedFrom(html: string, origin: string): string {
  const shown = html.replace(/<annotation [^>]*>[^<]*<\/annotation>/g, '');
  return `<meta charset='utf-8'>${shown.replace(/ (href|src)="(\/[^"]*)"/g, ` $1="${origin}$2"`)}`;
}
