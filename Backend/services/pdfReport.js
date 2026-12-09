const PDFDocument = require("pdfkit");
const path = require("path");

function textBlock(doc, label, value) {
  doc.moveDown(0.25).font("Helvetica-Bold").text(label).font("Helvetica").text(String(value || "Not available"));
}

function streamReport(report, res) {
  const doc = new PDFDocument({ size: "A4", margin: 50, bufferPages: true });
  const language = ["te", "hi"].includes(report.language) ? report.language : "en";
  const labels = {
    en: { scores: "Scores", overall: "Overall", content: "Content", communication: "Communication", results: "Question Results", answer: "Answer", score: "Score", feedback: "Feedback", sample: "Sample answer", strengths: "Strengths", weaknesses: "Weaknesses", suggestions: "Suggestions", analysis: "Communication Analysis" },
    te: { scores: "స్కోర్లు", overall: "మొత్తం", content: "విషయము", communication: "కమ్యూనికేషన్", results: "ప్రశ్న ఫలితాలు", answer: "సమాధానం", score: "స్కోరు", feedback: "అభిప్రాయం", sample: "నమూనా సమాధానం", strengths: "బలాలు", weaknesses: "మెరుగుపరచాల్సిన అంశాలు", suggestions: "సూచనలు", analysis: "కమ్యూనికేషన్ విశ్లేషణ" },
    hi: { scores: "स्कोर", overall: "कुल", content: "विषय-वस्तु", communication: "संचार", results: "प्रश्न परिणाम", answer: "उत्तर", score: "स्कोर", feedback: "प्रतिक्रिया", sample: "नमूना उत्तर", strengths: "ताकत", weaknesses: "कमज़ोरियाँ", suggestions: "सुझाव", analysis: "संचार विश्लेषण" }
  }[language];
  const fontPath = language === "te"
    ? path.resolve(__dirname, "../../Frontend/public/assets/fonts/NotoSansTelugu.ttf")
    : language === "hi"
      ? path.resolve(__dirname, "../../Frontend/public/assets/fonts/NotoSansDevanagari.ttf")
      : null;
  if (fontPath) {
    doc.registerFont("Indic", fontPath);
    doc.registerFont("Indic-Bold", fontPath);
  }
  const regularFont = fontPath ? "Indic" : "Helvetica";
  const boldFont = fontPath ? "Indic-Bold" : "Helvetica-Bold";
  if (fontPath) {
    const text = doc.text.bind(doc);
    const features = ["ccmp", "locl", "rlig", "liga", "clig", "abvm", "blwm"];
    doc.text = (value, x, y, options) => {
      if (x && typeof x === "object") return text(value, { ...x, features });
      return text(value, x, y, { ...(options || {}), features });
    };
  }
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="report-${report.id}.pdf"`);
  doc.pipe(res);

  doc.font(boldFont).fontSize(20).text(report.title || "Interview Report");
  doc.moveDown(0.25).font(regularFont).fontSize(10).text(`Generated: ${new Date().toISOString()}`);
  doc.moveDown();
  doc.font(boldFont).fontSize(14).text(labels.scores);
  doc.font(regularFont).text(`${labels.overall}: ${report.scores?.total || 0}/100`);
  doc.text(`${labels.content}: ${report.scores?.content || 0}/100`);
  doc.text(`${labels.communication}: ${report.scores?.communication || 0}/100`);

  doc.moveDown().font(boldFont).fontSize(14).text(labels.results);
  for (const [index, result] of (report.questionResults || []).entries()) {
    doc.moveDown(0.5).font(boldFont).fontSize(11).text(`${index + 1}. ${result.question}`);
    doc.font(regularFont).fontSize(10);
    doc.text(`${labels.answer}: ${result.answer || "Skipped"}`);
    doc.text(`${labels.score}: ${result.score}/100`);
    doc.text(`${labels.feedback}: ${result.feedback || "No feedback"}`);
    doc.text(`${labels.sample}: ${result.sampleAnswer || "Not available"}`);
  }

  doc.moveDown().font(boldFont).fontSize(14).text(labels.strengths);
  doc.font(regularFont).text((report.strengths || []).join("\n") || "No strengths identified");
  doc.moveDown().font(boldFont).fontSize(14).text(labels.weaknesses);
  doc.font(regularFont).text((report.weaknesses || []).join("\n") || "No weaknesses identified");
  doc.moveDown().font(boldFont).fontSize(14).text(labels.suggestions);
  doc.font(regularFont).text((report.suggestions || []).join("\n") || "No suggestions available");
  doc.moveDown().font(boldFont).fontSize(14).text(labels.analysis);
  doc.font(regularFont).text(report.communicationAnalysis?.summary || "No communication analysis available");

  const range = doc.bufferedPageRange();
  for (let page = range.start; page < range.start + range.count; page += 1) {
    doc.switchToPage(page);
    doc.font(regularFont).fontSize(9).text("Scored with rule-based-v1 (no AI used)", 50, 780, { align: "center", width: 495 });
  }
  doc.end();
}

module.exports = { streamReport };
