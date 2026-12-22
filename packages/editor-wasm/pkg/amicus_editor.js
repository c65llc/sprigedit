/* @ts-self-types="./amicus_editor.d.ts" */

/**
 * Build one coherent settled-document analysis snapshot.
 * @param {string} source
 * @param {DocumentAnalysisOpts} opts
 * @returns {DocumentAnalysis}
 */
export function analyzeDocument(source, opts) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.analyzeDocument(ptr0, len0, opts);
    return ret;
}

/**
 * Rewrite every heading to one spelling (see [`crate::canonicalise_headings`]).
 * @param {string} source
 * @param {HeadingStyle} style
 * @returns {string}
 */
export function canonicaliseHeadings(source, style) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.canonicaliseHeadings(ptr0, len0, style);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * Canonicalise headings and return the conversion's code-point position map.
 * @param {string} source
 * @param {HeadingStyle} style
 * @returns {FormatResult}
 */
export function canonicalise_headings_mapped(source, style) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.canonicalise_headings_mapped(ptr0, len0, style);
    return ret;
}

/**
 * The document’s name (see [`crate::display_name`]) — frontmatter title, then
 * filename, then `Untitled` (029 · 1 · Rule 4).
 * @param {string} source
 * @param {string | null} [file_name]
 * @returns {string}
 */
export function displayName(source, file_name) {
    let deferred3_0;
    let deferred3_1;
    try {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = isLikeNone(file_name) ? 0 : passStringToWasm0(file_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.displayName(ptr0, len0, ptr1, len1);
        deferred3_0 = ret[0];
        deferred3_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * Break a paragraph into evenly ending lines (see [`crate::even_lines`]).
 * @param {MeasuredParagraph} paragraph
 * @param {EvenLinesOpts} opts
 * @returns {EvenLinesResult}
 */
export function evenLines(paragraph, opts) {
    const ret = wasm.evenLines(paragraph, opts);
    return ret;
}

/**
 * Serialize a document into a target dialect (see
 * [`crate::export_to_dialect`]).
 * @param {string} source
 * @param {ExportDialect} dialect
 * @param {ExportOpts} opts
 * @returns {string}
 */
export function exportToDialect(source, dialect, opts) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.exportToDialect(ptr0, len0, dialect, opts);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * Return a fenced block's body with delimiter-adjacent line ending removed.
 * @param {string} block_source
 * @returns {string | undefined}
 */
export function fenceBody(block_source) {
    const ptr0 = passStringToWasm0(block_source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.fenceBody(ptr0, len0);
    let v2;
    if (ret[0] !== 0) {
        v2 = getStringFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    }
    return v2;
}

/**
 * The first keystroke into a blank document opens its title (see
 * [`crate::first_line_title`]).
 * @param {string} source
 * @param {Range} range
 * @param {string} inserted
 * @returns {EditResult | undefined}
 */
export function firstLineTitle(source, range, inserted) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(inserted, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.firstLineTitle(ptr0, len0, range, ptr1, len1);
    return ret;
}

/**
 * The document's whole footnote picture in one call — labels, references and
 * definitions (see [`crate::footnote_labels`]).
 *
 * One call rather than three because a surface always wants all of it: the
 * labels feed [`RichOpts::footnote_labels`], the references drive the peek,
 * and the definitions draw the Notes region. Three crossings to build one view
 * would be three chances for them to disagree.
 * @param {string} source
 * @returns {FootnoteIndex}
 */
export function footnoteIndex(source) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.footnoteIndex(ptr0, len0);
    return ret;
}

/**
 * Format a document into the canonical markdown style (see
 * [`crate::format_source`]). The result carries the formatted text plus the
 * original→formatted offset map; keep the caret stable with
 * `mapToVisual(result.map, caret)`.
 * @param {string} source
 * @param {FormatOpts} opts
 * @returns {FormatResult}
 */
export function formatSource(source, opts) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.formatSource(ptr0, len0, opts);
    return ret;
}

/**
 * The document's frontmatter as an ordered, span-carrying view, or `undefined`
 * when it has none (see [`crate::frontmatter`]).
 * @param {string} source
 * @returns {Frontmatter | undefined}
 */
export function frontmatter(source) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.frontmatter(ptr0, len0);
    return ret;
}

/**
 * Lines a projection leaves with no real text (see [`crate::fully_replaced_lines`]).
 * @param {string} block_source
 * @param {RichProjection} projection
 * @returns {FullyReplacedLines}
 */
export function fullyReplacedLines(block_source, projection) {
    const ptr0 = passStringToWasm0(block_source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.fullyReplacedLines(ptr0, len0, projection);
    return ret;
}

/**
 * Classify source-mode highlight spans (see [`crate::highlight_spans`]).
 * @param {string} source
 * @param {HighlightOpts} opts
 * @returns {HighlightResult}
 */
export function highlightSpans(source, opts) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.highlightSpans(ptr0, len0, opts);
    return ret;
}

/**
 * The ⏎ repair for a horizontal rule (see [`crate::input_rule`]).
 * @param {string} source
 * @param {Range} range
 * @returns {EditResult | undefined}
 */
export function inputRule(source, range) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.inputRule(ptr0, len0, range);
    return ret;
}

/**
 * Splice an insertion template into a range (see [`crate::insert_template`]).
 * @param {string} source
 * @param {Range} range
 * @param {InsertTemplate} template
 * @returns {EditResult}
 */
export function insertTemplate(source, range, template) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.insertTemplate(ptr0, len0, range, template);
    return ret;
}

/**
 * Whether `line` is a GFM task-list line (see [`crate::is_task_line`]).
 * @param {string} line
 * @returns {boolean}
 */
export function isTaskLine(line) {
    const ptr0 = passStringToWasm0(line, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.isTaskLine(ptr0, len0);
    return ret !== 0;
}

/**
 * What ⏎ should do inside a list or quote (see [`crate::list_continuation`]).
 * @param {string} source
 * @param {Range} range
 * @returns {EditResult | undefined}
 */
export function listContinuation(source, range) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.listContinuation(ptr0, len0, range);
    return ret;
}

/**
 * Translate a visual offset to a source offset (see [`crate::map_to_source`]).
 * @param {OffsetMap} map
 * @param {number} visual_off
 * @returns {number}
 */
export function mapToSource(map, visual_off) {
    const ret = wasm.mapToSource(map, visual_off);
    return ret >>> 0;
}

/**
 * Translate a source offset to a visual offset (see [`crate::map_to_visual`]).
 * @param {OffsetMap} map
 * @param {number} source_off
 * @returns {number}
 */
export function mapToVisual(map, source_off) {
    const ret = wasm.mapToVisual(map, source_off);
    return ret >>> 0;
}

/**
 * Build the raw↔visual offset map (see [`crate::offset_map`]).
 * @param {string} source
 * @param {MapOpts} opts
 * @returns {OffsetMap}
 */
export function offsetMap(source, opts) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.offsetMap(ptr0, len0, opts);
    return ret;
}

/**
 * Parse a fenced block using the core's canonical delimiter grammar.
 * @param {string} block_source
 * @returns {FenceBlock | undefined}
 */
export function parseFenceBlock(block_source) {
    const ptr0 = passStringToWasm0(block_source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.parseFenceBlock(ptr0, len0);
    return ret;
}

/**
 * Parse a block's source as a GFM table (see [`crate::parse_gfm_table`]).
 * @param {string} source
 * @returns {GfmTable | undefined}
 */
export function parseGfmTable(source) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.parseGfmTable(ptr0, len0);
    return ret;
}

/**
 * Parse a block's source as a `pp-block` typed fence (see
 * [`crate::parse_pp_block`]). `undefined` for a non-pp-block AND for a
 * malformed one — the surface renders a plain code fence, never an error.
 * @param {string} block_source
 * @returns {PpBlock | undefined}
 */
export function parsePpBlock(block_source) {
    const ptr0 = passStringToWasm0(block_source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.parsePpBlock(ptr0, len0);
    return ret;
}

/**
 * Parse a block source as a GFM task list (see [`crate::parse_task_list`]).
 * @param {string} source
 * @returns {TaskListResult}
 */
export function parseTaskList(source) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.parseTaskList(ptr0, len0);
    return ret;
}

/**
 * The markdown degrade for a `pp-block` source (see
 * [`crate::pp_block_fallback`]) — the B5 export contract (#1635).
 * @param {string} block_source
 * @returns {string | undefined}
 */
export function ppBlockFallback(block_source) {
    const ptr0 = passStringToWasm0(block_source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.ppBlockFallback(ptr0, len0);
    let v2;
    if (ret[0] !== 0) {
        v2 = getStringFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    }
    return v2;
}

/**
 * Build the render model for an inactive block (see [`crate::render_model`]).
 * @param {string} block_source
 * @param {RenderOpts} opts
 * @returns {BlockRender}
 */
export function renderModel(block_source, opts) {
    const ptr0 = passStringToWasm0(block_source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.renderModel(ptr0, len0, opts);
    return ret;
}

/**
 * Build the seamless rich projection for one block (see
 * [`crate::rich_projection`]).
 * @param {string} block_source
 * @param {RichOpts} opts
 * @returns {RichProjection}
 */
export function richProjection(block_source, opts) {
    const ptr0 = passStringToWasm0(block_source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.richProjection(ptr0, len0, opts);
    return ret;
}

/**
 * Map a rich offset back to its block-source offset (see
 * [`crate::rich_to_source`]).
 * @param {RichProjection} projection
 * @param {number} rich_off
 * @returns {number}
 */
export function richToSource(projection, rich_off) {
    const ret = wasm.richToSource(projection, rich_off);
    return ret >>> 0;
}

/**
 * The file-name stem a scratch document earns from its first line (see
 * [`crate::scratch_file_stem`]).
 * @param {string} source
 * @returns {string | undefined}
 */
export function scratchFileStem(source) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.scratchFileStem(ptr0, len0);
    let v2;
    if (ret[0] !== 0) {
        v2 = getStringFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    }
    return v2;
}

/**
 * Split a document into blocks (see [`crate::segment`]).
 * @param {string} source
 * @param {SegmentOpts} opts
 * @returns {SegmentResult}
 */
export function segment(source, opts) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.segment(ptr0, len0, opts);
    return ret;
}

/**
 * Report the toolbar state for a selection (see [`crate::selection_context`]).
 * @param {string} source
 * @param {Range} range
 * @returns {SelectionContext}
 */
export function selectionContext(source, range) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.selectionContext(ptr0, len0, range);
    return ret;
}

/**
 * Serialize a table to canonical GFM source (see [`crate::serialize_gfm_table`]).
 * @param {GfmTable} table
 * @returns {string}
 */
export function serializeGfmTable(table) {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.serializeGfmTable(table);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}

/**
 * Replace a fenced block's language token while preserving its other bytes.
 * @param {string} block_source
 * @param {string} language
 * @returns {string | undefined}
 */
export function setFenceLanguage(block_source, language) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(block_source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(language, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.setFenceLanguage(ptr0, len0, ptr1, len1);
    let v3;
    if (ret[0] !== 0) {
        v3 = getStringFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    }
    return v3;
}

/**
 * Indent or outdent the list items under a selection (see
 * [`crate::shift_list_items`]).
 * @param {string} source
 * @param {Range} range
 * @param {ListShift} shift
 * @returns {EditResult | undefined}
 */
export function shiftListItems(source, range, shift) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.shiftListItems(ptr0, len0, range, shift);
    return ret;
}

/**
 * The ink a role wears at an intensity, as Daylight token names (see
 * [`crate::source_ink`]).
 * @param {SourceRole} role
 * @param {SourceIntensity} intensity
 * @returns {SourceInkStyle}
 */
export function sourceInk(role, intensity) {
    const ret = wasm.sourceInk(role, intensity);
    return ret;
}

/**
 * The Source-ink table at both intensities (see [`crate::source_ink`]).
 * @returns {SourceInkTable}
 */
export function sourceInkTable() {
    const ret = wasm.sourceInkTable();
    return ret;
}

/**
 * The Source-ink role a highlight class plays (see [`crate::source_role`]).
 * @param {HighlightClass} kind
 * @returns {SourceRole}
 */
export function sourceRole(kind) {
    const ret = wasm.sourceRole(kind);
    return ret;
}

/**
 * Map a block-source offset to its rich offset (see [`crate::source_to_rich`]).
 * @param {RichProjection} projection
 * @param {number} source_off
 * @returns {number}
 */
export function sourceToRich(projection, source_off) {
    const ret = wasm.sourceToRich(projection, source_off);
    return ret >>> 0;
}

/**
 * Delete the column at `index` (see [`crate::table_delete_column`]).
 * @param {GfmTable} table
 * @param {number} index
 * @returns {GfmTable | undefined}
 */
export function tableDeleteColumn(table, index) {
    const ret = wasm.tableDeleteColumn(table, index);
    return ret;
}

/**
 * Delete the body row at `index` (see [`crate::table_delete_row`]).
 * @param {GfmTable} table
 * @param {number} index
 * @returns {GfmTable | undefined}
 */
export function tableDeleteRow(table, index) {
    const ret = wasm.tableDeleteRow(table, index);
    return ret;
}

/**
 * Terminal-style display width of `text` (see [`crate::table_display_width`]).
 * @param {string} text
 * @returns {number}
 */
export function tableDisplayWidth(text) {
    const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.tableDisplayWidth(ptr0, len0);
    return ret >>> 0;
}

/**
 * Insert an empty column at `index` (see [`crate::table_insert_column`]).
 * @param {GfmTable} table
 * @param {number} index
 * @returns {GfmTable | undefined}
 */
export function tableInsertColumn(table, index) {
    const ret = wasm.tableInsertColumn(table, index);
    return ret;
}

/**
 * Insert an empty body row at `index` (see [`crate::table_insert_row`]).
 * @param {GfmTable} table
 * @param {number} index
 * @returns {GfmTable | undefined}
 */
export function tableInsertRow(table, index) {
    const ret = wasm.tableInsertRow(table, index);
    return ret;
}

/**
 * Move a column from `from` to `to` (see [`crate::table_move_column`]).
 * @param {GfmTable} table
 * @param {number} from
 * @param {number} to
 * @returns {GfmTable | undefined}
 */
export function tableMoveColumn(table, from, to) {
    const ret = wasm.tableMoveColumn(table, from, to);
    return ret;
}

/**
 * Move a body row from `from` to `to` (see [`crate::table_move_row`]).
 * @param {GfmTable} table
 * @param {number} from
 * @param {number} to
 * @returns {GfmTable | undefined}
 */
export function tableMoveRow(table, from, to) {
    const ret = wasm.tableMoveRow(table, from, to);
    return ret;
}

/**
 * Normalize an in-flight cell edit (see [`crate::table_normalize_cell_text`]).
 * @param {string} text
 * @returns {string}
 */
export function tableNormalizeCellText(text) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.tableNormalizeCellText(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * Replace one cell's text (see [`crate::table_set_cell`]).
 * @param {GfmTable} table
 * @param {number} row
 * @param {number} col
 * @param {string} text
 * @returns {GfmTable | undefined}
 */
export function tableSetCell(table, row, col, text) {
    const val2 = +row;
    const val3 = +col;
    const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.tableSetCell(table, val2, val3, ptr0, len0);
    return ret;
}

/**
 * Set one column's alignment (see [`crate::table_set_column_align`]).
 * @param {GfmTable} table
 * @param {number} index
 * @param {TableAlign} align
 * @returns {GfmTable | undefined}
 */
export function tableSetColumnAlign(table, index, align) {
    const ret = wasm.tableSetColumnAlign(table, index, align);
    return ret;
}

/**
 * Keep a typed task label separated from its bare checkbox marker.
 * @param {string} source
 * @param {Range} range
 * @param {string} inserted
 * @returns {EditResult | undefined}
 */
export function taskMarkerSpace(source, range, inserted) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(inserted, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.taskMarkerSpace(ptr0, len0, range, ptr1, len1);
    return ret;
}

/**
 * Toggle a block-level command over a range (see [`crate::toggle_block`]).
 * @param {string} source
 * @param {Range} range
 * @param {BlockToggle} kind
 * @returns {EditResult}
 */
export function toggleBlock(source, range, kind) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.toggleBlock(ptr0, len0, range, kind);
    return ret;
}

/**
 * [`toggle_block`] with ambient options — the heading spelling it writes
 * (see [`crate::toggle_block_with`]).
 * @param {string} source
 * @param {Range} range
 * @param {BlockToggle} kind
 * @param {BlockToggleOpts} opts
 * @returns {EditResult}
 */
export function toggleBlockWith(source, range, kind, opts) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.toggleBlockWith(ptr0, len0, range, kind, opts);
    return ret;
}

/**
 * Toggle an inline mark over a range (see [`crate::toggle_inline`]).
 * @param {string} source
 * @param {Range} range
 * @param {InlineMark} mark
 * @returns {EditResult}
 */
export function toggleInline(source, range, mark) {
    const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.toggleInline(ptr0, len0, range, mark);
    return ret;
}

/**
 * Toggle the `index`-th task line's checkbox (see [`crate::toggle_task_line`]).
 * @param {string} source
 * @param {number} index
 * @returns {string}
 */
export function toggleTaskLine(source, index) {
    let deferred3_0;
    let deferred3_1;
    try {
        const val2 = +index;
        const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.toggleTaskLine(ptr0, len0, val2);
        deferred3_0 = ret[0];
        deferred3_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_208446807d0d1e30: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_Number_ff192a72a0dcdf6d: function(arg0) {
            const ret = Number(arg0);
            return ret;
        },
        __wbg_String_8564e559799eccda: function(arg0, arg1) {
            const ret = String(arg1);
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_boolean_get_4f1baf9a00be3c74: function(arg0) {
            const v = arg0;
            const ret = typeof(v) === 'boolean' ? v : undefined;
            return isLikeNone(ret) ? 0xFFFFFF : ret ? 1 : 0;
        },
        __wbg___wbindgen_debug_string_f249a2a76caa9a55: function(arg0, arg1) {
            const ret = debugString(arg1);
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_in_3f58a9d3b3a7eed2: function(arg0, arg1) {
            const ret = arg0 in arg1;
            return ret;
        },
        __wbg___wbindgen_is_function_741ff2bb612836f5: function(arg0) {
            const ret = typeof(arg0) === 'function';
            return ret;
        },
        __wbg___wbindgen_is_object_8b968c3ab8e96595: function(arg0) {
            const val = arg0;
            const ret = typeof(val) === 'object' && val !== null;
            return ret;
        },
        __wbg___wbindgen_is_string_fc456fee5d3317de: function(arg0) {
            const ret = typeof(arg0) === 'string';
            return ret;
        },
        __wbg___wbindgen_is_undefined_be5b34249ff1fc15: function(arg0) {
            const ret = arg0 === undefined;
            return ret;
        },
        __wbg___wbindgen_jsval_loose_eq_b2f214e2e4b30e36: function(arg0, arg1) {
            const ret = arg0 == arg1;
            return ret;
        },
        __wbg___wbindgen_number_get_934b640d0889af78: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'number' ? obj : undefined;
            getDataViewMemory0().setFloat64((arg0 >>> 0) + 8 * 1, isLikeNone(ret) ? 0 : ret, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, !isLikeNone(ret), true);
        },
        __wbg___wbindgen_string_get_7ce8eee7fd327545: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'string' ? obj : undefined;
            var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            var len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_call_40b008ba32f73991: function() { return handleError(function (arg0, arg1) {
            const ret = arg0.call(arg1);
            return ret;
        }, arguments); },
        __wbg_done_57e08d0be6e30c02: function(arg0) {
            const ret = arg0.done;
            return ret;
        },
        __wbg_entries_7bb1459bd9b5c2b9: function(arg0) {
            const ret = Object.entries(arg0);
            return ret;
        },
        __wbg_get_635eea311fa1a291: function() { return handleError(function (arg0, arg1) {
            const ret = Reflect.get(arg0, arg1);
            return ret;
        }, arguments); },
        __wbg_get_d7176cfb76d71114: function(arg0, arg1) {
            const ret = arg0[arg1 >>> 0];
            return ret;
        },
        __wbg_get_unchecked_e6325ad374eff861: function(arg0, arg1) {
            const ret = arg0[arg1 >>> 0];
            return ret;
        },
        __wbg_get_with_ref_key_fc601247060b7204: function(arg0, arg1) {
            const ret = arg0[arg1];
            return ret;
        },
        __wbg_instanceof_ArrayBuffer_12cdaa4161423e6b: function(arg0) {
            let result;
            try {
                result = arg0 instanceof ArrayBuffer;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_Uint8Array_d7aeb0dcb3108fea: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Uint8Array;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_isArray_bcf1376d0d732d08: function(arg0) {
            const ret = Array.isArray(arg0);
            return ret;
        },
        __wbg_isSafeInteger_1a35ba4d31e71d38: function(arg0) {
            const ret = Number.isSafeInteger(arg0);
            return ret;
        },
        __wbg_iterator_e4c5e8f68ada7b58: function() {
            const ret = Symbol.iterator;
            return ret;
        },
        __wbg_length_186163212ffe79c3: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_length_b03a0fabb109b1e9: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_new_13de428334042d26: function(arg0) {
            const ret = new Uint8Array(arg0);
            return ret;
        },
        __wbg_new_37eb45aaf5eeb820: function() {
            const ret = new Array();
            return ret;
        },
        __wbg_new_cd4348290afae586: function() {
            const ret = new Object();
            return ret;
        },
        __wbg_next_178c1651c11432b3: function(arg0) {
            const ret = arg0.next;
            return ret;
        },
        __wbg_next_af5ac6a08bb0a717: function() { return handleError(function (arg0) {
            const ret = arg0.next();
            return ret;
        }, arguments); },
        __wbg_prototypesetcall_13162965d1fe7aa3: function(arg0, arg1, arg2) {
            Uint8Array.prototype.set.call(getArrayU8FromWasm0(arg0, arg1), arg2);
        },
        __wbg_set_d2d33b52458e984a: function(arg0, arg1, arg2) {
            arg0[arg1 >>> 0] = arg2;
        },
        __wbg_set_e4b9a833d288759a: function(arg0, arg1, arg2) {
            arg0[arg1] = arg2;
        },
        __wbg_value_e0f328965e184931: function(arg0) {
            const ret = arg0.value;
            return ret;
        },
        __wbindgen_generic_0000000000000001: function(arg0) {
            // Cast intrinsic for `F64 -> Externref`.
            const ret = arg0;
            return ret;
        },
        __wbindgen_generic_0000000000000002: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            table.set(0, undefined);
            table.set(1024, undefined);
            table.set(1025, null);
            table.set(1026, true);
            table.set(1027, false);
        },
    };
    return {
        __proto__: null,
        "./amicus_editor_bg.js": import0,
    };
}

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

function debugString(val) {
    switch (typeof val) {
        // primitive types
        case 'number':
        case 'boolean':
        case 'undefined':
        return `${val}`;
        case 'string':
        return JSON.stringify(val);
        case 'bigint':
        return `${val}n`;
        case 'symbol':
        return val.description !== undefined
            ? `Symbol(${val.description})`
            : 'Symbol';
        case 'function':
        return typeof val.name === 'string' && val.name !== ''
            ? `Function(${val.name})`
            : 'Function';
        case 'object': {
            if (val === null) {
                return 'null';
            }
            // objects
            if (Array.isArray(val)) {
                return '[' + Array.from(val, debugString).join(', ') + ']';
            }
            // errors
            if (val instanceof Error) {
                return `${val.name}: ${val.message}\n${val.stack}`;
            }

            const toStringOutput = toString.call(val);
            // Test for built-in
            const className = /\[object ([^\]]+)\]/.exec(toStringOutput)?.[1];

            // Failed to match the standard '[object ClassName]'
            if (className === undefined) {
                return toStringOutput;
            }
            if (className === 'Object') {
                // we're a user defined class or Object
                // JSON.stringify avoids problems with cycles, and is generally much
                // easier than looping through ownProperties of `val`.
                try {
                    return 'Object(' + JSON.stringify(val) + ')';
                } catch (_) {
                    return 'Object';
                }
            }
            // TODO we could test for more things here, like `Set`s and `Map`s.
            return className;
        }
        // Per MDN: 'This list of values is exhaustive.'
        // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/typeof#description
    }
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(bytes) {
    numBytesDecoded += bytes.length;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
        cachedTextDecoder.decode();
        numBytesDecoded = bytes.length;
    }
    return cachedTextDecoder.decode(bytes);
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedDataViewMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

let __wbg_init_promise;
async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;
    if (__wbg_init_promise === undefined) {
        __wbg_init_promise = __wbg_init_once(module_or_path);
        __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
    }
    return __wbg_init_promise;
}

async function __wbg_init_once(module_or_path) {

    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('amicus_editor_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
