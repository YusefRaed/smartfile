// The list of everything SmartFile can do. Shared by the home page (tiles, search, smart drop) and the Operations page.
export const TOOLS = [
  { id: "compress", icon: "\u21e9", title: "Compress a file", text: "Make PDF, Word or Excel files smaller.", href: "compress.html", words: "compress shrink smaller reduce size email optimize", types: ["pdf", "docx", "xlsx"] },
  { id: "word_to_pdf", icon: "W", title: "Word to PDF", text: "Turn .docx documents into clean, shareable PDFs.", href: "operations.html?op=word_to_pdf", words: "word docx convert pdf", types: ["docx"] },
  { id: "excel_to_pdf", icon: "\u25a6", title: "Excel to PDF", text: "Convert every sheet of a workbook into PDF pages.", href: "operations.html?op=excel_to_pdf", words: "excel xlsx spreadsheet sheet convert pdf", types: ["xlsx"] },
  { id: "jpg_to_pdf", icon: "\u25a7", title: "Pictures to PDF", text: "Turn JPG or PNG photos and scans into one neat PDF.", href: "operations.html?op=jpg_to_pdf", words: "jpg jpeg png image photo picture scan convert pdf", types: ["jpg", "jpeg", "png"] },
  { id: "pdf_to_word", icon: "\u2197", title: "PDF to Word", text: "Get editable Word text from a PDF.", href: "operations.html?op=pdf_to_word", words: "pdf word docx convert editable", types: ["pdf"] },
  { id: "ocr", icon: "Aa", title: "Scan to text (OCR)", text: "Make scanned PDFs searchable in English, Arabic or German.", href: "ocr.html", words: "ocr scan scanned text searchable recognise recognize arabic german", types: ["pdf"] },
  { id: "edit_text", icon: "\u270e", title: "Edit PDF text", text: "Change, add or erase text right on the page.", href: "editor.html?tab=edit&tool=text", words: "edit change text type write erase fix correct", types: ["pdf"] },
  { id: "organize", icon: "\u2637", title: "Organize pages", text: "Reorder, rotate, duplicate or delete pages.", href: "editor.html?tab=organize", words: "organize organise reorder rotate duplicate delete pages move", types: ["pdf"] },
  { id: "merge", icon: "\u29c9", title: "Merge PDFs", text: "Combine several PDFs into one file.", href: "editor.html?tab=organize&hint=merge", words: "merge combine join together add pdf", types: ["pdf"] },
  { id: "watermark", icon: "\u224b", title: "Add a watermark", text: "Stamp CONFIDENTIAL or DRAFT on every page.", href: "editor.html?tab=watermark", words: "watermark stamp confidential draft", types: ["pdf"] },
  { id: "sign", vip: true, icon: "\u2710", title: "Sign or draw", text: "Draw a signature or sketch on a page.", href: "editor.html?tab=edit&tool=draw", words: "sign signature draw pen handwriting sketch", types: ["pdf"] },
  { id: "markup", vip: true, icon: "\u25ac", title: "Highlight & mark up", text: "Highlight, underline or strike out text.", href: "editor.html?tab=edit&tool=highlight", words: "highlight underline strike strikethrough mark annotate", types: ["pdf"] },
  { id: "split", icon: "\u2702", title: "Split PDF", text: "Cut a PDF into parts by ranges, every N pages or one page each.", href: "tool.html?tool=split", words: "split divide separate cut break ranges pages zip", types: ["pdf"] },
  { id: "extract_pages", icon: "\u21f1", title: "Extract pages", text: "Keep only the pages you pick, in one new PDF.", href: "tool.html?tool=extract_pages", words: "extract select pick keep pages remove delete", types: ["pdf"] },
  { id: "pdf_to_jpg", icon: "J", title: "PDF to JPG", text: "Turn pages into JPG pictures.", href: "operations.html?op=pdf_to_jpg", words: "pdf jpg jpeg image picture convert export pages", types: ["pdf"] },
  { id: "pdf_to_png", icon: "P", title: "PDF to PNG", text: "Turn pages into sharp PNG pictures.", href: "operations.html?op=pdf_to_png", words: "pdf png image picture convert export pages", types: ["pdf"] },
  { id: "extract_images", icon: "\u25a3", title: "Extract images", text: "Pull the pictures out of a PDF. JPEGs keep full quality.", href: "tool.html?tool=extract_images", words: "extract images pictures photos pull save", types: ["pdf"] },
  { id: "crop", icon: "\u2b1a", title: "Crop PDF", text: "Drag a box on the page and trim the margins.", href: "tool.html?tool=crop", words: "crop trim margins cut box", types: ["pdf"] },
  { id: "numbers", icon: "#", title: "Add page numbers", text: "Number every page: position, format and start.", href: "tool.html?tool=numbers", words: "page numbers number numbering footer header", types: ["pdf"] },
  { id: "compare", icon: "\u21c4", title: "Compare two PDFs", text: "See which pages and words changed between versions.", href: "tool.html?tool=compare", words: "compare difference diff changes versions two", types: ["pdf"] },
];

const extOf = (name) => (String(name || "").match(/\.([a-z0-9]+)$/i)?.[1] || "").toLowerCase();

// Every typed word must start a word of the tool's title, description or keywords ("shr" finds Compress via "shrink").
// Tools whose title matches come first, so Enter on "scan" opens "Scan to text" before "Pictures to PDF".
export function searchTools(query, tools = TOOLS) {
  const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return tools;
  const starts = (text, w) => text.toLowerCase().split(/[^a-z0-9]+/).some((x) => x.startsWith(w));
  return tools
    .filter((t) => words.every((w) => starts(`${t.title} ${t.text} ${t.words}`, w)))
    .map((t, i) => ({ t, i, rank: words.every((w) => starts(t.title, w)) ? 0 : 1 }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.t);
}

// What can be done with a file of this name, in display order.
export const suggestTools = (filename, tools = TOOLS) => { const e = extOf(filename); return e ? tools.filter((t) => t.types.includes(e)) : []; };
export const withFile = (href) => `${href}${href.includes("?") ? "&" : "?"}file=1`;

// How tools are grouped on the Tools page and on the home page. Every tool belongs to exactly one group.
export const GROUPS = [
  { id: "convert", color: "#2f6fed", title: "Convert", text: "Change a file into another format", ids: ["word_to_pdf", "pdf_to_word", "excel_to_pdf", "pdf_to_jpg", "pdf_to_png", "jpg_to_pdf"] },
  { id: "pages", color: "#0d9488", title: "Organize pages", text: "Merge, split, reorder, crop and number", ids: ["merge", "split", "extract_pages", "organize", "crop", "numbers"] },
  { id: "edit", color: "#7c3aed", title: "Edit & mark up", text: "Change text, sign, highlight, stamp", ids: ["edit_text", "sign", "markup", "watermark"] },
  { id: "smart", color: "#d97706", title: "Shrink, read & compare", text: "Make smaller, searchable or find differences", ids: ["compress", "ocr", "extract_images", "compare"] },
];
export const groupOf = (id) => GROUPS.find((g) => g.ids.includes(id))?.id;
