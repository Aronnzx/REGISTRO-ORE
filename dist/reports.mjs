import { statuses, kilometersText, fullName, labelMonth, labelDate, dateFor, pad } from './core.mjs?v=12'

// Impaginazione identica alla scheda cartacea AT SYSTEM SERVICE: un foglio A4 con 31 righe fisse.
const pageWidth = 595.28
const pageHeight = 841.89
const left = 47
const columns = [45, 45, 45, 45, 45, 45, 45, 186]
const edges = columns.reduce((list, width) => [...list, list.at(-1) + width], [left])
const right = edges.at(-1)
const headTop = 40
const infoRow = 24
const headBottom = headTop + infoRow * 3
const rowsTop = headBottom + 46
const rowHeight = 20
const totalTop = rowsTop + 31 * rowHeight
const totalBottom = totalTop + 22
const headings = [['GIORNO'], ['DATA'], ['ORE IN', 'SEDE'], ['ORE', 'FUORI', 'SEDE'], ['ORE', 'VIAGGI'], ['KM'], ['NOTE'], ['LUOGO']]
const dayLetters = ['D', 'L', 'M', 'M', 'G', 'V', 'S']
const lineHeight = 11.5
const bottom = 790
const colors = { ink: '#000000', grey: '#a6a6a6', muted: '#4d4d4d', white: '#ffffff' }
// Dove si è lavorato: il luogo scritto oppure, se manca, «In sede» / «Fuori sede» in base alle ore.
function workPlace(entry) {
  const typed = String(entry.luogo || '').trim()
  if (typed || !['lavoro', 'altro'].includes(entry.status)) return typed
  const where = [entry.sede ? 'In sede' : '', entry.fuori ? 'Fuori sede' : ''].filter(Boolean)
  return where.length ? where.join(' / ') : entry.viaggio ? 'In viaggio' : ''
}
const hoursText = minutes => minutes == null ? '' :
  minutes % 60 ? `${Math.floor(minutes / 60)}:${pad(minutes % 60)}` : String(minutes / 60)

const loadedScripts = new Map()
function loadScript(path, globalName) {
  if (globalThis[globalName]) return Promise.resolve(globalThis[globalName])
  if (!loadedScripts.has(path)) {
    loadedScripts.set(path, new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = path
      script.onload = () => resolve(globalThis[globalName])
      script.onerror = () => {
        loadedScripts.delete(path)
        script.remove()
        reject(new Error('Impossibile caricare il componente di esportazione. Riprova con una connessione.'))
      }
      document.head.append(script)
    }))
  }
  return loadedScripts.get(path)
}

function textPaper(pdf, fonts) {
  const context = document.createElement('canvas').getContext('2d')
  const allowed = Object.fromEntries(Object.entries(fonts).map(([key, font]) => [key, new Set(font.getCharacterSet())]))
  const canEncode = (string, style) => Array.from(string).every(letter => allowed[style].has(letter.codePointAt(0)))
  const cssFont = (size, style) => `${style === 'bold' ? 700 : 400} ${size}px Arial, sans-serif`
  function width(string, size, style) {
    if (canEncode(string, style)) return fonts[style].widthOfTextAtSize(string, size)
    context.font = cssFont(size, style)
    return context.measureText(string).width
  }
  function bitmap(string, size, style, color, nominalWidth) {
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil((nominalWidth + 2) * 3)
    canvas.height = Math.ceil(size * 1.65 * 3)
    const ctx = canvas.getContext('2d')
    ctx.scale(3, 3)
    ctx.font = cssFont(size, style)
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = color
    ctx.fillText(string, 0, size)
    return canvas
  }
  return { pdf, fonts, canEncode, width, bitmap }
}

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('it', { granularity: 'grapheme' }) : null
const graphemes = text => segmenter ? Array.from(segmenter.segment(text), item => item.segment) : Array.from(text)
function wrap(raw, width, size, style, paper) {
  const result = []
  const fits = value => paper.width(value, size, style) <= width
  for (const paragraph of String(raw).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')) {
    let line = ''
    for (const token of paragraph.match(/\s+|\S+/gu) ?? []) {
      if (fits(line + token)) {
        line += token
        continue
      }
      if (line) result.push(line)
      line = ''
      if (/^\s+$/u.test(token)) continue
      if (fits(token)) {
        line = token
        continue
      }
      for (const part of graphemes(token)) {
        if (line && !fits(line + part)) {
          result.push(line)
          line = ''
        }
        line += part
      }
    }
    result.push(line)
  }
  return result
}

function pngSize(dataUrl) {
  try {
    const head = atob(dataUrl.split(',')[1].slice(0, 44))
    const at = index => [0, 1, 2, 3].reduce((sum, step) => sum * 256 + head.charCodeAt(index + step), 0)
    const size = { width: at(16), height: at(20) }
    return size.width > 0 && size.height > 0 ? size : null
  } catch { return null }
}

// Testo che deve stare in una cella: riduce il corpo e va a capo; se non basta, taglia con «…».
function fitBox(raw, width, height, paper, max = 8, min = 5, style = 'regular') {
  const value = String(raw ?? '').replace(/\r\n?/g, '\n').replace(/\n\s*\n+/g, '\n').trim()
  if (!value) return { lines: [], size: max, step: max, cut: false }
  for (let size = max; size >= min; size -= 0.5) {
    const lines = wrap(value, width, size, style, paper)
    const step = size * 1.12
    if (lines.length * step <= height - 2.5) return { lines, size, step, cut: false }
  }
  const step = min * 1.12
  const room = Math.max(1, Math.floor((height - 2.5) / step))
  const lines = wrap(value, width, min, style, paper).slice(0, room)
  let last = graphemes(lines[room - 1] ?? '')
  while (last.length && paper.width(last.join('').trimEnd() + '…', min, style) > width) last.pop()
  lines[room - 1] = last.join('').trimEnd() + '…'
  return { lines, size: min, step, cut: true }
}

function layoutReport(report, paper) {
  const { profile, rows, total, year, month } = report
  const period = labelMonth(year, month)
  const pages = []
  const back = []
  const front = []
  const ink = []
  const rect = (x, top, w, h, fill) => back.push({ type: 'rect', x, top, w, h, fill })
  const line = (x, top, endX, endY, weight = 0.8) => front.push({ type: 'line', x, top, endX, endY, fill: colors.ink, weight })
  const text = (value, x, baseline, size = 8, style = 'regular', fill = colors.ink, align = 'left', list = ink) => {
    if (!value) return
    const w = paper.width(value, size, style)
    const start = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x
    list.push({ type: 'text', value, x: start, baseline, size, style, fill, w })
  }
  const middle = (top, height, size) => top + height / 2 + size * 0.359
  const single = (value, column, top, height, size, style = 'regular') => {
    if (!value) return
    const width = columns[column]
    const measured = paper.width(value, size, style)
    const display = measured > width - 5 ? size * (width - 5) / measured : size
    text(value, edges[column] + width / 2, middle(top, height, display), display, style, colors.ink, 'center')
  }
  const block = (fit, x, top, height, align = 'left') => {
    const count = fit.lines.length
    fit.lines.forEach((value, index) =>
      text(value, x, middle(top, height, fit.size) + (index - (count - 1) / 2) * fit.step, fit.size, 'regular', colors.ink, align))
  }
  const spaced = (value, centerX, baseline, size, style, gap) => {
    const letters = Array.from(value)
    const widths = letters.map(letter => paper.width(letter, size, style))
    let x = centerX - (widths.reduce((sum, width) => sum + width, 0) + gap * (letters.length - 1)) / 2
    letters.forEach((letter, index) => {
      if (letter.trim()) text(letter, x, baseline, size, style)
      x += widths[index] + gap
    })
  }

  // Intestazione: logo a sinistra, cognome, nome e mese sopra la colonna Luogo.
  const logoCell = { x: left, w: edges[7] - left, top: headTop, h: headBottom - headTop }
  const size = profile.logo ? pngSize(profile.logo) : null
  if (size) {
    const boxW = logoCell.w - 16
    const boxH = logoCell.h - 10
    const scale = Math.min(boxW / size.width, boxH / size.height)
    const w = size.width * scale
    const h = size.height * scale
    back.push({ type: 'logo', x: logoCell.x + (logoCell.w - w) / 2, top: logoCell.top + (logoCell.h - h) / 2, w, h })
  } else {
    const center = logoCell.x + logoCell.w / 2
    spaced('AT SYSTEM SERVICE', center, headTop + 39, 19, 'regular', 1.6)
    spaced('WELDING PIPING & MECHANICAL ASSEMBLY', center, headTop + 52, 5.6, 'regular', 1.5)
  }
  const info = [['COGNOME', profile.cognome], ['NOME', profile.nome], ['MESE', period]]
  info.forEach(([label, value], index) => {
    const top = headTop + index * infoRow
    text(label, edges[7] + 3, middle(top, infoRow, 7), 7)
    const content = String(value || '').toUpperCase()
    const start = edges[7] + 46
    const room = right - start - 4
    const measured = paper.width(content, 10.5, 'regular')
    const display = measured > room ? 10.5 * room / measured : 10.5
    text(content, start, middle(top, infoRow, display) + 1, display)
    if (index) line(edges[7], top, right, top)
  })
  line(left, headTop, right, headTop)
  line(left, headTop, left, headBottom)
  line(edges[7], headTop, edges[7], headBottom)
  line(right, headTop, right, headBottom)

  // Titoli delle colonne.
  headings.forEach((heading, index) => {
    const center = edges[index] + columns[index] / 2
    if (index === 7) {
      text(heading[0], center, headBottom + 14, 7.5, 'regular', colors.ink, 'center')
      return
    }
    block({ lines: heading, size: 7.5, step: 9.6 }, center, headBottom, rowsTop - headBottom, 'center')
  })

  // 31 righe fisse, come sul modulo.
  const overflow = []
  const used = { sede: false, fuori: false, viaggio: false, meters: false }
  for (let day = 1; day <= 31; day++) {
    const top = rowsTop + (day - 1) * rowHeight
    const row = rows[day - 1]
    if (!row) continue
    const { key, entry } = row
    single(dayLetters[dateFor(key).getDay()], 0, top, rowHeight, 8.5)
    single(String(day), 1, top, rowHeight, 8, 'bold')
    if (!entry) continue
    ;['sede', 'fuori', 'viaggio'].forEach((field, index) => {
      if (entry[field] != null) used[field] = true
      single(hoursText(entry[field]), 2 + index, top, rowHeight, 9.5)
    })
    if (entry.meters != null) used.meters = true
    single(entry.meters == null ? '' : kilometersText(entry.meters), 5, top, rowHeight, 9)
    const status = entry.status !== 'lavoro' ? statuses[entry.status] : ''
    const place = [status, workPlace(entry)].filter(Boolean).join(' · ').toUpperCase()
    const note = fitBox(entry.note, columns[6] - 6, rowHeight, paper, 7.5, 5)
    const where = fitBox(place, columns[7] - 10, rowHeight, paper, 8.5, 5)
    block(note, edges[6] + 3, top, rowHeight)
    block(where, edges[7] + 5, top, rowHeight)
    if (note.cut || where.cut) overflow.push({ key, note: entry.note, place })
  }

  // Riga del totale con le celle grigie del modulo.
  const totalH = totalBottom - totalTop
  rect(edges[1], totalTop, columns[1], totalH, colors.grey)
  rect(edges[6], totalTop, right - edges[6], totalH, colors.grey)
  text('TOTALE', edges[0] + 4, middle(totalTop, totalH, 8), 8, 'bold')
  ;['sede', 'fuori', 'viaggio'].forEach((field, index) => {
    if (used[field]) single(hoursText(total[field]), 2 + index, totalTop, totalH, 9.5, 'bold')
  })
  if (used.meters) single(kilometersText(total.meters), 5, totalTop, totalH, 9, 'bold')

  // Griglia.
  for (let index = 0; index <= 31; index++) line(left, rowsTop + index * rowHeight, right, rowsTop + index * rowHeight)
  line(left, headBottom, right, headBottom)
  line(left, totalBottom, right, totalBottom)
  edges.forEach(x => line(x, headBottom, x, totalBottom))

  pages.push([...back, ...front, ...ink])

  // Testi troppo lunghi per la cella: pagina aggiuntiva con il testo completo.
  if (overflow.length) {
    let page
    let y
    const fresh = () => {
      page = []
      pages.push(page)
      text(`NOTE COMPLETE · ${period.toUpperCase()}`, left, 60, 11, 'bold', colors.ink, 'left', page)
      y = 82
    }
    fresh()
    for (const item of overflow) {
      const parts = [
        ...(item.note ? [['Note', item.note]] : []),
        ...(item.place ? [['Luogo', item.place]] : []),
      ].map(([label, value]) => wrap(`${label}: ${value}`, right - left, 9, 'regular', paper))
      if (y + 16 > bottom) fresh()
      text(labelDate(item.key), left, y, 9.5, 'bold', colors.ink, 'left', page)
      y += 14
      for (const lines of parts) {
        for (const value of lines) {
          if (y > bottom) fresh()
          text(value, left, y, 9, 'regular', colors.ink, 'left', page)
          y += lineHeight
        }
        y += 3
      }
      y += 8
    }
    pages.forEach((items, index) => {
      text(`Pagina ${index + 1} di ${pages.length}`, right, 822, 7.5, 'regular', colors.muted, 'right', items)
    })
  }
  return pages
}

const scaledImage = (image, { w, h }) => {
  const scale = Math.min(w / image.width, h / image.height)
  return [image.width * scale, image.height * scale]
}
async function writePdf(document, pdfLib, paper, pages, profile, title) {
  const color = value => pdfLib.rgb(...[1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16) / 255))
  const logo = profile.logo ? await document.embedPng(profile.logo) : null
  document.setTitle(title)
  document.setCreator('Registro Ore Lavoro')
  for (const items of pages) {
    const page = document.addPage([pageWidth, pageHeight])
    for (const item of items) {
      const { x, top, w, h, fill, stroke, type } = item
      if (type === 'rect') page.drawRectangle({ x, y: pageHeight - top - h, width: w, height: h,
        color: color(fill), ...(stroke ? { borderColor: color(stroke), borderWidth: 0.45 } : {}) })
      if (type === 'line') page.drawLine({ start: { x, y: pageHeight - top }, end: { x: item.endX, y: pageHeight - item.endY },
        color: color(fill), thickness: item.weight ?? 0.45, lineCap: pdfLib.LineCapStyle.Projecting })
      if (type === 'logo' && logo) {
        const [width, height] = scaledImage(logo, item)
        page.drawImage(logo, { x, y: pageHeight - top - height, width, height })
      }
      if (type !== 'text') continue
      if (paper.canEncode(item.value, item.style)) {
        page.drawText(item.value, { x, y: pageHeight - item.baseline, size: item.size,
          font: paper.fonts[item.style], color: color(fill) })
      } else {
        const canvas = paper.bitmap(item.value, item.size, item.style, fill, w)
        const image = await document.embedPng(canvas.toDataURL())
        const height = canvas.height / 3
        page.drawImage(image, { x, y: pageHeight - item.baseline + item.size - height, width: canvas.width / 3, height })
      }
    }
  }
  return document.save()
}

export async function pdfReport(report) {
  const pdfLib = await loadScript('./vendor/pdf-lib.min.js', 'PDFLib')
  const pdf = await pdfLib.PDFDocument.create()
  const regular = await pdf.embedFont(pdfLib.StandardFonts.Helvetica)
  const bold = await pdf.embedFont(pdfLib.StandardFonts.HelveticaBold)
  const paper = textPaper(pdf, { regular, bold })
  const pages = layoutReport(report, paper)
  const bytes = await writePdf(pdf, pdfLib, paper, pages, report.profile, `Registro ore · ${labelMonth(report.year, report.month)}`)
  return { bytes, pages }
}

export function renderPaper(pages, logo) {
  const fragment = document.createDocumentFragment()
  pages.forEach((items, index) => {
    const page = document.createElement('div')
    page.className = 'paper'
    page.setAttribute('role', 'group')
    page.setAttribute('aria-label', `Pagina ${index + 1} di ${pages.length}`)
    function ratio(value, total) { return `${value / total * 100}%` }
    items.forEach(item => {
      const node = document.createElement(item.type === 'logo' ? 'img' : 'span')
      node.className = `ink-${item.type}`
      node.style.left = ratio(item.x, pageWidth)
      if (item.type === 'text') {
        node.style.top = ratio(item.baseline, pageHeight)
        node.style.fontSize = `${item.size / pageWidth * 100}cqw`
        node.style.fontWeight = item.style === 'bold' ? 700 : 400
        node.style.color = item.fill
        node.textContent = item.value
      } else {
        node.style.top = ratio(item.top, pageHeight)
        if (item.type === 'line') {
          const stroke = `max(1px, ${(item.weight ?? 0.45) / pageWidth * 100}cqw)`
          node.style.width = item.endX === item.x ? stroke : ratio(item.endX - item.x, pageWidth)
          node.style.height = item.endY === item.top ? stroke : ratio(item.endY - item.top, pageHeight)
        } else {
          node.style.width = ratio(item.w, pageWidth)
          node.style.height = ratio(item.h, pageHeight)
        }
        if (item.type === 'logo') {
          node.src = logo
          node.alt = 'Logo aziendale'
        } else {
          node.style.background = item.fill
          if (item.stroke) node.style.border = `1px solid ${item.stroke}`
        }
      }
      page.append(node)
    })
    fragment.append(page)
  })
  return fragment
}

const xmlHeader = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const docRels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const pkgRels = 'http://schemas.openxmlformats.org/package/2006/relationships'
const xText = value => String(value).replace(/_[xX][0-9a-fA-F]{4}_/g, match => '_x005F_' + match.slice(1))
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
  .replaceAll('\r', '&#13;')
const cell = (ref, value, style = 0) => value == null ? `<c r="${ref}" s="${style}"/>` :
  typeof value === 'number' ? `<c r="${ref}" s="${style}"><v>${value}</v></c>` :
    `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xText(value)}</t></is></c>`
const formula = (ref, expression, cached, style) =>
  `<c r="${ref}" s="${style}"><f>${xText(expression)}</f><v>${cached}</v></c>`
const rowXml = (index, cells, height) => `<row r="${index}"${height ? ` ht="${height}" customHeight="1"` : ''}>${cells.join('')}</row>`
const excelDay = key => {
  const d = dateFor(key)
  const days = Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(1899, 11, 31)) / 86400000)
  return days >= 60 ? days + 1 : days
}
const excelDuration = minutes => minutes === null || minutes === undefined ? null : minutes / 1440
const excelKm = meters => meters == null ? null : meters / 1000
const relationships = pairs => `${xmlHeader}<Relationships xmlns="${pkgRels}">${pairs.map(([id, kind, target]) =>
  `<Relationship Id="${id}" Type="${docRels}/${kind}" Target="${target}"/>`).join('')}</Relationships>`
const filesTypes = `${xmlHeader}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`
const fontXml = (color = 'FF182739', bold = false, size = 11) =>
  `<font>${bold ? '<b/>' : ''}<sz val="${size}"/><color rgb="${color}"/><name val="Calibri"/><family val="2"/></font>`
const fillXml = color => `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/><bgColor indexed="64"/></patternFill></fill>`
const xf = (fmt, font, fill, alignment = '') => `<xf numFmtId="${fmt}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1"${alignment ? ` applyAlignment="1"><alignment ${alignment}/></xf>` : '/>'}`
const themeStyles = `${xmlHeader}<styleSheet xmlns="${main}">
<numFmts count="3"><numFmt numFmtId="164" formatCode="[h]&quot; h &quot;mm&quot; min&quot;"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy"/><numFmt numFmtId="166" formatCode="0.###"/></numFmts>
<fonts count="4">${fontXml()}${fontXml('FFFFFFFF', true)}${fontXml('FF102741', true, 16)}${fontXml('FF102741', true)}</fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fillXml('FF102741')}${fillXml('FFDCEAF5')}</fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="10">${[xf(0,0,0),xf(0,2,0),xf(0,1,2,'wrapText="1" vertical="center"'),xf(165,0,0),
  xf(164,0,0),xf(166,0,0),xf(0,0,0,'vertical="top" wrapText="1"'),xf(0,3,3),xf(164,3,3),xf(166,3,3)].join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normale" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`
export async function xlsxReport({ year, month, rows, profile, total }) {
  const JSZip = await loadScript('./vendor/jszip.min.js', 'JSZip')
  const zip = new JSZip()
  const data = [
    rowXml(1, [cell('A1', 'Registro ore lavoro', 1)], 27),
    rowXml(2, [cell('A2', 'Lavoratore'), cell('B2', fullName(profile), 6)], 30),
    rowXml(3, [cell('A3', 'Azienda'), cell('B3', profile.azienda, 6)], 30),
    rowXml(4, [cell('A4', 'Periodo'), cell('B4', labelMonth(year, month))], 18),
    rowXml(6, ['Giorno','Data','Ore in sede','Ore fuori sede','Ore di viaggio','Chilometri','Note','Luogo','Stato']
      .map((value, index) => cell(`${'ABCDEFGHI'[index]}6`, value, 2)), 25),
  ]
  rows.forEach(({ weekday, key, entry }, index) => {
    const n = index + 7
    const values = [weekday, excelDay(key), excelDuration(entry?.sede), excelDuration(entry?.fuori),
      excelDuration(entry?.viaggio), excelKm(entry?.meters), entry?.note, entry?.luogo, entry ? statuses[entry.status] : null]
    const lineCount = Math.max(1, ...[entry?.note, entry?.luogo].map(value => (value || '').split('\n')
      .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 28)), 0)))
    data.push(rowXml(n, values.map((value, col) => cell('ABCDEFGHI'[col] + n, value, [0,3,4,4,4,5,6,6,0][col])),
      Math.min(390, lineCount * 17 + 2)))
  })
  const last = 6 + rows.length
  const sumAt = last + 1
  data.push(rowXml(sumAt, [cell('A' + sumAt, 'Totale', 7), cell('B' + sumAt, null, 7),
    ...['sede', 'fuori', 'viaggio', 'meters'].map((key, i) => {
      const letter = 'CDEF'[i]
      return formula(letter + sumAt, `SUM(${letter}7:${letter}${last})`, i === 3 ? excelKm(total.meters) : excelDuration(total[key]), i === 3 ? 9 : 8)
    })], 22))
  data.push(rowXml(sumAt + 2, [cell('A' + (sumAt + 2), 'Totale ore', 7),
    formula('C' + (sumAt + 2), `SUM(C${sumAt}:E${sumAt})`, excelDuration(total.hours), 8)], 21))
  Object.entries(statuses).forEach(([key, label], i) => {
    const n = sumAt + 4 + i
    data.push(rowXml(n, [cell('A' + n, label), formula('B' + n, `COUNTIF(I7:I${last},"${label}")`, total.counts[key], 0)]))
  })
  const widths = [19, 16, 17, 17, 17, 16, 49, 37, 16]
  zip.file('[Content_Types].xml', filesTypes)
  zip.file('_rels/.rels', relationships([['rId1', 'officeDocument', 'xl/workbook.xml']]))
  zip.file('xl/workbook.xml', `${xmlHeader}<workbook xmlns="${main}" xmlns:r="${docRels}"><sheets><sheet name="Registro mensile" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`)
  zip.file('xl/_rels/workbook.xml.rels', relationships([['rId1', 'worksheet', 'worksheets/sheet1.xml'], ['rId2', 'styles', 'styles.xml']]))
  zip.file('xl/styles.xml', themeStyles)
  zip.file('xl/worksheets/sheet1.xml', `${xmlHeader}<worksheet xmlns="${main}">
    <sheetViews><sheetView workbookViewId="0"><pane ySplit="6" topLeftCell="A7" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A7" sqref="A7"/></sheetView></sheetViews>
    <sheetFormatPr defaultRowHeight="17"/><cols>${widths.map((width, i) => `<col min="${i+1}" max="${i+1}" width="${width}" customWidth="1"/>`).join('')}</cols>
    <sheetData>${data.join('')}</sheetData><mergeCells count="4"><mergeCell ref="A1:I1"/><mergeCell ref="B2:I2"/><mergeCell ref="B3:I3"/><mergeCell ref="B4:I4"/></mergeCells>
    <pageMargins left="0.25" right="0.25" top="0.35" bottom="0.35" header="0.15" footer="0.15"/>
  </worksheet>`)
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
