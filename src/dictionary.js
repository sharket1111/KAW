import words from './data/words.txt';
import extra from './data/extra.txt';
import { Dictionary } from './rules.js';

let dictionary = null;

/** 처음 쓸 때 한 번만 읽는다 */
export function getDictionary() {
  dictionary ??= Dictionary.parse(`${words}\n${extra}`);
  return dictionary;
}
