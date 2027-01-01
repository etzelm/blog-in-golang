// resume.typ — renders the distributed one-page PDF résumé from resume.json,
// the SAME single source the website's about page reads. Compile with:
//   typst compile blog/data/resume.typ "Mitchell-Etzel's-Resume.pdf" \
//     --font-path blog/data/fonts --ignore-system-fonts
//
// Font: Liberation Sans, bundled in data/fonts/ (OFL — see data/fonts/LICENSE).
// --ignore-system-fonts makes the output byte-identical on every machine,
// independent of whatever fonts happen to be installed.

#let data = json("resume.json")
// Vertical rhythm, tuned so the page holds every section on one US Letter
// page (CI fails the build if it ever spills to a second page).
#let SEC_ABOVE = 17pt  // gap above a section header
#let SEC_RULE = 8pt    // header text to its rule
#let SEC_BELOW = 11pt  // rule to the section's first line
#let JOB_GAP = 6pt     // job title row to its bullets
#let JOB_AFTER = 10pt  // last bullet to the next job
#let EDU_GAP = 6pt     // between education rows
#let b = data.basics

// Metadata that search engines show for the PDF: the same subjects as the
// Person on the home page (basics.keywords), and the summary as description.
#set document(
  title: b.name + " — Résumé",
  author: b.name,
  description: data.summary,
  keywords: b.at("keywords", default: ()),
)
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

// Section header with an underline rule. One block with its own spacing so
// typst's default paragraph and block gaps do not stack around the header.
#let section(title) = block(above: SEC_ABOVE, below: SEC_BELOW, sticky: true, width: 100%)[
  #set block(spacing: SEC_RULE)
  #text(size: 13pt, weight: "bold", fill: rgb("#0b5cad"))[#upper(title)]
  #line(length: 100%, stroke: 0.6pt + rgb("#9aa0a6"))
]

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
// block first after the hero). Absent key: nothing is printed. Printed in the
// Experience style to keep the one-page budget: one bullet per item, the title
// bold and linked (no printed URL), then the role and the detail. An item's
// optional "pdf.detail" is the shorter PDF wording of "detail", and
// "pdf.include": false keeps an item on the website only.
#if "featured" in data {
  let f = data.featured
  section(f.title)
  if "intro" in f and f.intro != "" {
    text(size: 9.5pt)[#f.intro]
  }
  let printed = f.items.filter(it => not ("pdf" in it and it.pdf.at("include", default: true) == false))
  list(..printed.map(it => {
    let detail = if "pdf" in it and "detail" in it.pdf { it.pdf.detail } else { it.detail }
    [#link(it.link)[#text(weight: "bold")[#it.title]]#if "meta" in it and it.meta != "" [ (#it.meta)]: #detail]
  }))
}

// ── Experience ───────────────────────────────────────────────────────────
#section("Experience")
#for job in data.work {
  if job.pdf.include {
    block(breakable: false, width: 100%, below: JOB_AFTER)[
      #set block(spacing: JOB_GAP)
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
  }
}

// ── Education ─────────────────────────────────────────────────────────────
#section("Education")
#for ed in data.education {
  block(below: EDU_GAP, grid(
    columns: (1fr, auto),
    align: (left, right),
    [#text(weight: "bold")[#ed.degree] #h(8pt) #text(size: 9.5pt, fill: rgb("#444444"))[#ed.school]],
    text(size: 9.5pt, fill: rgb("#444444"))[#pretty(ed.dates)],
  ))
}

// ── Computer Skills ───────────────────────────────────────────────────────
#section("Computer Skills")
#for sk in data.skills {
  block(spacing: 3.4pt)[#text(weight: "bold")[#sk.category:] #sk.items]
}
