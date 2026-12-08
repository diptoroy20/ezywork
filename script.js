let excelWorkbook = null;

pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

function openConverter() {
    document.getElementById("converter").scrollIntoView({
        behavior: "smooth"
    });
    document.getElementById("previewBtn").hidden = true;
    document.getElementById("previewContainer").hidden = true;
}

// Improved OCR row and column grouping
function makeOCRRows(words) {
    const rows = [];

    words.forEach(word => {
        if (!word.text.trim()) return;

        const y = (word.bbox.y0 + word.bbox.y1) / 2;

        let row = rows.find(r => Math.abs(r.y - y) < 10);

        if (!row) {
            row = { y, cells: [] };
            rows.push(row);
        }

        row.cells.push({
            x: word.bbox.x0,
            right: word.bbox.x1,
            text: word.text
        });
    });

    rows.sort((a, b) => a.y - b.y);

    return rows.map(row => {
        row.cells.sort((a, b) => a.x - b.x);

        const merged = [];

        row.cells.forEach(cell => {
            const previous = merged[merged.length - 1];

            if (previous && cell.x - previous.right < 18) {
                previous.text += " " + cell.text;
                previous.right = cell.right;
            } else {
                merged.push({ ...cell });
            }
        });

        return merged.map(cell => cell.text);
    });
}

// Improved selectable PDF text grouping
function makePDFRows(items) {
    const positioned = items
        .filter(item => item.str && item.str.trim())
        .map(item => ({
            x: item.transform[4],
            y: item.transform[5],
            width: item.width || 0,
            text: item.str.trim()
        }))
        .sort((a, b) => b.y - a.y || a.x - b.x);

    const rows = [];

    positioned.forEach(item => {
        let row = rows.find(r => Math.abs(r.y - item.y) < 4);

        if (!row) {
            row = { y: item.y, cells: [] };
            rows.push(row);
        }

        row.cells.push(item);
    });

    rows.sort((a, b) => b.y - a.y);

    return rows.map(row => {
        row.cells.sort((a, b) => a.x - b.x);

        const merged = [];

        row.cells.forEach(cell => {
            const previous = merged[merged.length - 1];

            const gap = previous
                ? cell.x - (previous.x + previous.width)
                : Infinity;

            if (previous && gap >= -2 && gap < 10) {
                previous.text += " " + cell.text;
                previous.width =
                    Math.max(
                        previous.x + previous.width,
                        cell.x + cell.width
                    ) - previous.x;
            } else {
                merged.push({ ...cell });
            }
        });

        return merged.map(cell => cell.text);
    });
}

// Convert PDF
async function convertPDF() {
    const file = document.getElementById("pdfFile").files[0];
    const status = document.getElementById("status");
    const downloadBtn = document.getElementById("downloadBtn");
    const convertBtn = document.getElementById("convertBtn");

    if (!file || file.type !== "application/pdf") {
        status.textContent = "Please select a valid PDF file.";
        return;
    }

    let ocrWorker = null;

    try {
        convertBtn.disabled = true;
        downloadBtn.hidden = true;
        document.getElementById("previewBtn").hidden = true;
        document.getElementById("previewContainer").hidden = true;
        excelWorkbook = null;

        status.textContent = "Opening PDF...";

        const pdf = await pdfjsLib.getDocument({
            data: new Uint8Array(await file.arrayBuffer())
        }).promise;

        const workbook = XLSX.utils.book_new();
        let successfulPages = 0;

        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {

            status.textContent =
                `Processing page ${pageNumber} of ${pdf.numPages}...`;

            const page = await pdf.getPage(pageNumber);
            const content = await page.getTextContent();

            let rows = [];

            const selectableText = content.items
                .map(item => item.str)
                .join(" ")
                .trim();

            // First try normal PDF text extraction
            if (selectableText.length >= 30) {
                rows = makePDFRows(content.items);
            }

            // If no selectable text exists, use OCR
            if (rows.length === 0) {
                status.textContent =
                    `Scanned page detected. Running OCR on page ${pageNumber}...`;

                if (!ocrWorker) {
                    ocrWorker = await Tesseract.createWorker(
                        "eng",
                        1,
                        {
                            logger: message => {
                                if (message.status === "recognizing text") {
                                    status.textContent =
                                        `OCR progress (page ${pageNumber}): ${Math.round(message.progress * 100)}%`;
                                }
                            }
                        }
                    );
                }

                const viewport = page.getViewport({ scale: 2 });
                const canvas = document.createElement("canvas");

                canvas.width = viewport.width;
                canvas.height = viewport.height;

                const context = canvas.getContext("2d");

                await page.render({
                    canvasContext: context,
                    viewport: viewport
                }).promise;

                const result = await ocrWorker.recognize(canvas);

                rows = makeOCRRows(result.data.words || []);

                canvas.width = 0;
                canvas.height = 0;
            }

            if (rows.length > 0) {
                const worksheet = XLSX.utils.aoa_to_sheet(rows);

                // Automatically adjust Excel column widths
                const maxColumns = Math.max(...rows.map(row => row.length));

                worksheet["!cols"] = Array.from(
                    { length: maxColumns },
                    (_, columnIndex) => {
                        const maxLength = rows.reduce(
                            (max, row) => Math.max(
                                max,
                                String(row[columnIndex] ?? "").length
                            ),
                            0
                        );

                        return {
                            wch: Math.min(Math.max(maxLength + 2, 10), 40)
                        };
                    }
                );

                XLSX.utils.book_append_sheet(
                    workbook,
                    worksheet,
                    `Page_${pageNumber}`
                );

                successfulPages++;
            }
        }

        if (successfulPages === 0) {
            throw new Error("No readable text found in this PDF.");
        }

        excelWorkbook = workbook;

        status.textContent =
            `Success! Processed ${successfulPages} of ${pdf.numPages} pages.`;

        downloadBtn.hidden = false;
        document.getElementById("previewBtn").hidden = false;

    } catch (error) {
        console.error(error);
        status.textContent = "Conversion failed: " + error.message;

    } finally {
        if (ocrWorker) {
            await ocrWorker.terminate();
        }

        convertBtn.disabled = false;
    }
}

// Download Excel
function downloadExcel() {
    if (!excelWorkbook) return;

    XLSX.writeFile(
        excelWorkbook,
        "My_Workspace_Converted.xlsx"
    );
}

// Show converted Excel data
function previewExcel() {
    if (!excelWorkbook) return;

    const container = document.getElementById("previewContainer");
    const content = document.getElementById("previewContent");

    content.replaceChildren();

    excelWorkbook.SheetNames.forEach(sheetName => {
        const sheet = excelWorkbook.Sheets[sheetName];

        const rows = XLSX.utils.sheet_to_json(sheet, {
            header: 1,
            defval: ""
        });

        const heading = document.createElement("h3");
        heading.textContent = sheetName;
        content.appendChild(heading);

        if (!rows.length || !rows.some(row =>
            row.some(cell => String(cell).trim() !== "")
        )) {
            const message = document.createElement("p");
            message.textContent = "No readable data found.";
            content.appendChild(message);
            return;
        }

        const table = document.createElement("table");
        table.className = "preview-table";

        const maxColumns = Math.max(...rows.map(row => row.length));

        const thead = document.createElement("thead");
        const headerRow = document.createElement("tr");

        ["Row", ...Array.from(
            { length: maxColumns },
            (_, i) => `Column ${i + 1}`
        )].forEach(value => {
            const th = document.createElement("th");
            th.textContent = value;
            headerRow.appendChild(th);
        });

        thead.appendChild(headerRow);
        table.appendChild(thead);

        const tbody = document.createElement("tbody");

        rows.slice(0, 20).forEach((row, index) => {
            const tr = document.createElement("tr");

            const numberCell = document.createElement("td");
            numberCell.textContent = index + 1;
            tr.appendChild(numberCell);

            for (let i = 0; i < maxColumns; i++) {
                const td = document.createElement("td");
                td.textContent = row[i] ?? "";
                tr.appendChild(td);
            }

            tbody.appendChild(tr);
        });

        table.appendChild(tbody);
        content.appendChild(table);

        if (rows.length > 20) {
            const note = document.createElement("p");
            note.textContent =
                `Showing first 20 of ${rows.length} rows. Download Excel for all data.`;
            content.appendChild(note);
        }
    });

    container.hidden = false;
}

function closePreview() {
    document.getElementById("previewContainer").hidden = true;
}
