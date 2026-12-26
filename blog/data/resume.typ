// resume.typ — renders the distributed one-page PDF résumé from resume.json,
// the SAME single source the website's about page reads. Compile with:
//   typst compile blog/data/resume.typ "Mitchell-Etzel's-Resume.pdf" \
//     --font-path blog/data/fonts --ignore-system-fonts
//
// Font: Liberation Sans, bundled in data/fonts/ (OFL — see data/fonts/LICENSE).
// --ignore-system-fonts makes the output byte-identical on every machine,
// independent of whatever fonts happen to be installed.

#let data = json("resume.json")
#let b = data.basics

#set document(title: b.name + " — Résumé", author: b.name)
#set page(paper: "us-letter", margin: (x: 0.5in, top: 0.5in, bottom: 0.45in))
#set text(
  font: "Liberation Sans",
  size: 10pt,
  fill: rgb("#1a1a1a"),
)
#set par(leading: 0.52em, justify: false)
#show link: set text(fill: rgb("#0b5cad"))

// Tight, clean bullet lists.
#set list(marker: text(fill: rgb("#0b5cad"))[•], indent: 2pt, body-indent: 6pt, spacing: 4pt)

// Pretty date ranges: "December 2024 - February 2026" -> en dash.
#let pretty(s) = s.replace(" - ", " – ")

// Section header with an underline rule.
#let section(title) = {
  v(5.5pt)
  text(size: 13pt, weight: "bold", fill: rgb("#0b5cad"))[#upper(title)]
  v(1.5pt)
  line(length: 100%, stroke: 0.6pt + rgb("#9aa0a6"))
  v(3.5pt)
}

// ── Header ───────────────────────────────────────────────────────────────
#text(size: 21pt, weight: "bold")[#b.name]
#v(2.5pt)
#text(size: 9pt)[
  Email: #link("mailto:" + b.email)[#b.email]
  #h(6pt) | #h(6pt) Professional Blog: #link("https://" + b.blog)[#b.blog]
  #h(6pt) | #h(6pt) LinkedIn: #link("https://" + b.linkedin)[#b.linkedin]
  #h(6pt) | #h(6pt) GitHub: #link("https://" + b.github)[#b.github]
]

// ── Summary ──────────────────────────────────────────────────────────────
// Rendered headerless to keep the one-page budget: two lines of italic
// positioning directly under the contact line.
#v(4pt)
#text(size: 9.5pt, style: "italic", fill: rgb("#333333"))[#data.summary]

// ── Featured (optional) ──────────────────────────────────────────────────
// The lead block from resume.json "featured" (the website shows the same
// block first after the hero). Absent key: nothing is printed. Links print
// without scheme and query string to stay short; the target is the full URL.
#let compact(url) = url.replace("https://", "").split("?").at(0)
#if "featured" in data {
  let f = data.featured
  section(f.title)
  if "intro" in f and f.intro != "" {
    text(size: 9.5pt)[#f.intro]
    v(2pt)
  }
  for it in f.items {
    block(breakable: false, width: 100%)[
      #grid(
        columns: (1fr, auto),
        [#text(weight: "bold")[#it.title]#if "meta" in it and it.meta != "" [ #h(4pt) #text(size: 9pt, fill: rgb("#555555"))[#it.meta]]],
        text(size: 8.5pt)[#link(it.link)[#compact(it.link)]],
      )
      #v(-3pt)
      #text(size: 9.5pt)[#it.detail]
    ]
    v(3pt)
  }
}

// ── Experience ───────────────────────────────────────────────────────────
#section("Experience")
#for job in data.work {
  if job.pdf.include {
    block(breakable: false, width: 100%)[
      #grid(
        columns: (1fr, auto),
        align: (left, right),
        text(weight: "bold")[#job.title #sym.dash.en #job.company],
        text(size: 9.5pt, fill: rgb("#444444"))[#pretty(job.dates)],
      )
      // No invisible characters here: a word joiner after "/" would keep
      // CI/CD-style terms on one line, but zero-width codepoints break ATS
      // keyword matching and get flagged by AI-detection scanners.
      #list(..job.pdf.bullets)
    ]
    v(4pt)
  }
}

// ── Education ─────────────────────────────────────────────────────────────
#section("Education")
#for ed in data.education {
  grid(
    columns: (1fr, auto),
    align: (left, right),
    [#text(weight: "bold")[#ed.degree] #h(8pt) #text(size: 9.5pt, fill: rgb("#444444"))[#ed.school]],
    text(size: 9.5pt, fill: rgb("#444444"))[#pretty(ed.dates)],
  )
  v(2pt)
}

// ── Computer Skills ───────────────────────────────────────────────────────
#section("Computer Skills")
#for sk in data.skills {
  block(spacing: 3.4pt)[#text(weight: "bold")[#sk.category:] #sk.items]
}
