//! The same statement or report as `pdf.rs` writes, as a page for Edge to
//! print, for when the document holds text the PDF standard fonts cannot show.
//!
//! `pdf.rs` sets text in the fourteen fonts every PDF reader has, which carry
//! only Latin letters: a customer or an item named in Tamil came out as "????"
//! on a statement or a report. Embedding a Tamil font there would also mean
//! shaping it (a Tamil vowel sign can sit before the consonant it follows), and
//! that is a layout engine. Edge already is one, already turns the A4 invoice
//! into a PDF for email (`invoice_mail.rs`), and has Windows' own Tamil font,
//! Nirmala UI.
//!
//! So a document that is all Latin is still written by `pdf.rs`, exactly as
//! before, with no Edge needed; only one `pdf.rs` would spoil comes here.

use crate::pdf::PdfDoc;

/// Whether `pdf.rs` would have to write any of this text as `?`.
pub fn needs_html(doc: &PdfDoc) -> bool {
    let mut all = vec![&doc.title];
    all.extend(doc.subtitle.iter());
    all.extend(doc.footer.iter());
    for (a, b) in doc.meta.iter().chain(doc.totals.iter()) {
        all.push(a);
        all.push(b);
    }
    all.extend(doc.columns.iter().map(|c| &c.label));
    all.extend(doc.rows.iter().flatten());
    all.iter().any(|s| s.chars().any(lost_in_pdf))
}

/// The characters `pdf::pdf_text` has no way to write but `?`.
fn lost_in_pdf(c: char) -> bool {
    (c as u32) >= 256 && !matches!(c, '\u{20B9}' | '\u{2013}' | '\u{2014}' | '\u{2018}' | '\u{2019}' | '\u{201C}' | '\u{201D}' | '\u{2026}')
}

fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

/// The page: heading, the facts under it, the table (its heading repeated on
/// every printed page), the totals and the footer. Square, like the till.
pub fn html(doc: &PdfDoc) -> String {
    let total_width: f64 = doc.columns.iter().map(|c| c.width.max(0.0)).sum::<f64>().max(f64::EPSILON);
    let mut h = String::new();
    h.push_str("<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>");
    h.push_str(&esc(&doc.title));
    h.push_str("</title><style>\
        @page { size: A4; margin: 15mm 15mm 18mm 15mm; }\
        * { border-radius: 0; }\
        body { font-family: 'Nirmala UI', 'Latha', 'Segoe UI', Arial, sans-serif; font-size: 9.5pt; color: #000; margin: 0; }\
        h1 { font-size: 16pt; margin: 0 0 2pt 0; }\
        .sub { font-size: 10pt; margin: 0 0 8pt 0; }\
        .meta { margin: 0 0 10pt 0; border-collapse: collapse; }\
        .meta td { padding: 1pt 12pt 1pt 0; vertical-align: top; }\
        .meta td:first-child { color: #444; }\
        table.rows { width: 100%; border-collapse: collapse; table-layout: fixed; }\
        table.rows th { text-align: left; font-weight: bold; border-bottom: 1px solid #000; padding: 3pt 4pt; }\
        table.rows td { padding: 2pt 4pt; border-bottom: 1px solid #ddd; vertical-align: top; overflow-wrap: anywhere; }\
        table.rows .r { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }\
        table.rows tr.b td { font-weight: bold; }\
        thead { display: table-header-group; }\
        tr { break-inside: avoid; }\
        .totals { margin: 10pt 0 0 auto; border-collapse: collapse; }\
        .totals td { padding: 2pt 4pt; }\
        .totals td:last-child { text-align: right; font-weight: bold; font-variant-numeric: tabular-nums; }\
        .foot { margin-top: 14pt; font-size: 8.5pt; color: #444; }\
        </style></head><body>");
    h.push_str(&format!("<h1>{}</h1>", esc(&doc.title)));
    if let Some(sub) = &doc.subtitle {
        h.push_str(&format!("<p class=\"sub\">{}</p>", esc(sub)));
    }
    if !doc.meta.is_empty() {
        h.push_str("<table class=\"meta\">");
        for (label, value) in &doc.meta {
            h.push_str(&format!("<tr><td>{}</td><td>{}</td></tr>", esc(label), esc(value)));
        }
        h.push_str("</table>");
    }
    h.push_str("<table class=\"rows\"><colgroup>");
    for c in &doc.columns {
        h.push_str(&format!("<col style=\"width:{:.2}%\">", c.width.max(0.0) / total_width * 100.0));
    }
    h.push_str("</colgroup><thead><tr>");
    for c in &doc.columns {
        let class = if c.align_right { " class=\"r\"" } else { "" };
        h.push_str(&format!("<th{class}>{}</th>", esc(&c.label)));
    }
    h.push_str("</tr></thead><tbody>");
    for (i, row) in doc.rows.iter().enumerate() {
        let bold = if doc.bold_rows.contains(&i) { " class=\"b\"" } else { "" };
        h.push_str(&format!("<tr{bold}>"));
        for (j, c) in doc.columns.iter().enumerate() {
            let cell = row.get(j).map(String::as_str).unwrap_or("");
            let class = if c.align_right { " class=\"r\"" } else { "" };
            h.push_str(&format!("<td{class}>{}</td>", esc(cell)));
        }
        h.push_str("</tr>");
    }
    h.push_str("</tbody></table>");
    if !doc.totals.is_empty() {
        h.push_str("<table class=\"totals\">");
        for (label, value) in &doc.totals {
            h.push_str(&format!("<tr><td>{}</td><td>{}</td></tr>", esc(label), esc(value)));
        }
        h.push_str("</table>");
    }
    if let Some(foot) = &doc.footer {
        h.push_str(&format!("<p class=\"foot\">{}</p>", esc(foot)));
    }
    h.push_str("</body></html>");
    h
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::Column;

    fn doc(name: &str) -> PdfDoc {
        PdfDoc {
            title: "Statement".into(),
            subtitle: Some("1 Dec 2026 to 13 Dec 2026".into()),
            meta: vec![("Customer".into(), name.into())],
            columns: vec![
                Column { label: "Item".into(), width: 3.0, align_right: false },
                Column { label: "Amount".into(), width: 1.0, align_right: true },
            ],
            rows: vec![vec![name.into(), "45.00".into()], vec!["Brought forward".into(), "10.00".into()]],
            bold_rows: vec![1],
            totals: vec![("Balance".into(), "55.00".into())],
            footer: None,
        }
    }

    #[test]
    fn a_document_all_in_english_stays_with_the_pdf_writer() {
        assert!(!needs_html(&doc("Café Ravi – ₹ “paid”")));
    }

    #[test]
    fn a_tamil_name_anywhere_goes_to_edge_instead_of_becoming_question_marks() {
        assert!(needs_html(&doc("புளி")));
        let mut d = doc("Ravi");
        d.footer = Some("நன்றி".into());
        assert!(needs_html(&d));
    }

    #[test]
    fn the_page_carries_the_tamil_as_written_and_escapes_markup() {
        let page = html(&doc("துவரம்பருப்பு <b>&"));
        assert!(page.contains("<meta charset=\"utf-8\">"));
        assert!(page.contains("துவரம்பருப்பு &lt;b&gt;&amp;"));
        assert!(page.contains("Nirmala UI"));
        assert!(page.contains("<tr class=\"b\"><td>Brought forward</td>"));
        assert!(page.contains("<col style=\"width:75.00%\">"));
        assert!(page.contains("<th class=\"r\">Amount</th>"));
    }
}
