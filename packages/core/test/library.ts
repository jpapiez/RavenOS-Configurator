// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// The real library/ as the app reads it, for the tests.
import { libraryBoards, libraryEntries } from '../../../scripts/read-library.mjs';
import { boardsFromFiles, libraryFileSet, printersFromFiles } from '../src/library-data.js';
import { libraryAsFiles } from '../src/library-render.js';

export const FILES: Record<string, string> = libraryFileSet(libraryBoards(), libraryAsFiles(libraryEntries()));
export const BOARDS = boardsFromFiles(FILES).boards;
export const PRINTERS = printersFromFiles(FILES).printers;
