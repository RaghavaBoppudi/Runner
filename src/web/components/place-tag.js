// The city you told a recruiter you live in, as a small tag beside one of their emails.
import { esc } from '../html.js';

/** places: every place you told them, newest first. */
export const placeTag = (places = []) =>
  (places.length ? `<span class="place-tag" title="Location mentioned: ${esc(places.join(' · '))}">${esc(places[0])}</span>` : '');
