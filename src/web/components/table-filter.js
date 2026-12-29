// The Filter box above a long table: it hides the rows that don't match as you type (public/js/ui/filter.js).
import { esc } from '../html.js';
import { icon } from '../icons.js';

const WORTH_FILTERING = 6;   // rows; a shorter table is read at a glance

/** noun: what the rows are, for screen readers. table: the table's id. */
export const tableFilter = ({ noun, table, rows }) => (rows > WORTH_FILTERING
  ? `<label class="search-pill">${icon('search')}<span class="visually-hidden">Filter ${esc(noun)}</span><input type="search" placeholder="Filter" data-filter="#${esc(table)} tbody > tr" autocomplete="off"></label>` : '');
