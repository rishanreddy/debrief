/** Sort whatever a person drops or chooses into a robot log and original CAD files. */

export interface IncomingFile { file: File; path: string }
export type IncomingLog = { kind: 'wpilog'; entry: IncomingFile } | { kind: 'driver_station'; entry: IncomingFile };
export interface Intake { log: IncomingLog | null; cad: IncomingFile[] }

export class IntakeError extends Error {}

const LOG_FILE = /\.(wpilog|dslog|dsevents)$/i;
const TELEMETRY_FILE = /\.dslog$/i;
const MODEL_FILE = /\.(gltf|glb)$/i;
const RESOURCE_FILE = /\.(bin|png|jpe?g|webp|ktx2|basis|dds|avif)$/i;
const SYSTEM_FILE = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini|\._[^/]*)$|(^|\/)__MACOSX\//i;

export const CAD_ACCEPT = '.gltf,.glb,.bin,.png,.jpg,.jpeg,.webp,.ktx2,.basis,.dds,.avif';
export const INTAKE_ACCEPT = `.wpilog,.dsevents,${CAD_ACCEPT}`;
const MAX_LOG_BYTES = 100 * 1024 * 1024;
const MAX_CAD_FILES = 2048;
const MAX_CAD_FILE_BYTES = 512 * 1024 * 1024;
const MAX_CAD_BYTES = 1024 * 1024 * 1024;
const MAX_FOLDER_ENTRIES = 5000;

export function fromList(list: FileList | File[]): IncomingFile[] {
  return Array.from(list, file => ({ file, path: file.webkitRelativePath || file.name }));
}

/** Choose the log and the one CAD export in a mixed selection. Unrelated files are ignored. */
export function sortIntake(items: IncomingFile[]): Intake {
  const usable = items.filter(item => !SYSTEM_FILE.test(item.path));
  const found = usable.filter(item => LOG_FILE.test(item.path));
  // The Driver Station telemetry file is never read. It is set aside when its event file is chosen too.
  const logs = found.filter(item => !TELEMETRY_FILE.test(item.path));
  const models = usable.filter(item => MODEL_FILE.test(item.path));
  const cad = [...models, ...usable.filter(item => RESOURCE_FILE.test(item.path))];
  if (found.length > logs.length && !logs.length) throw new IntakeError('Debrief reads the Driver Station .dsevents file only. Choose the .dsevents file.');
  if (!logs.length && !cad.length) throw new IntakeError('Choose a .dsevents or .wpilog robot log, or a .gltf or .glb robot model.');
  const wpilog = logs.find(item => /\.wpilog$/i.test(item.path));
  if (wpilog && logs.length > 1) throw new IntakeError('Choose one robot log at a time. Your other saved logs will stay available.');
  const events = logs.filter(item => /\.dsevents$/i.test(item.path));
  if (events.length > 1) throw new IntakeError('Choose one robot log at a time. Your other saved logs will stay available.');
  if (logs.some(item => item.file.size === 0)) throw new IntakeError('A selected log file is empty. Choose a file that contains recorded data.');
  if (logs.some(item => item.file.size > MAX_LOG_BYTES)) throw new IntakeError('Choose a log smaller than 100 MB.');
  const [event] = events;
  const log: IncomingLog | null = wpilog ? { kind: 'wpilog', entry: wpilog }
    : event ? { kind: 'driver_station', entry: event } : null;
  if (cad.length) {
    if (models.length > 1) throw new IntakeError('Choose one robot export with its resources. A folder with several models needs one selected export.');
    if (!models.length) throw new IntakeError("Add the robot's .gltf or .glb file together with its resources.");
    if (cad.length > MAX_CAD_FILES || cad.some(item => item.file.size > MAX_CAD_FILE_BYTES) || cad.reduce((total, item) => total + item.file.size, 0) > MAX_CAD_BYTES) {
      throw new IntakeError('Choose an export under 1 GB. Individual files must be under 512 MB.');
    }
  }
  return { log, cad };
}

/** Setup accepts CAD only, so a log cannot bypass unfinished setup. */
export function sortCadIntake(items: IncomingFile[]): IncomingFile[] {
  if (items.some(item => LOG_FILE.test(item.path))) throw new IntakeError('This step needs your robot CAD. Choose a .glb file or a .gltf export folder. Open your logs after setup.');
  if (!items.some(item => MODEL_FILE.test(item.path))) throw new IntakeError('Choose your robot’s .glb file or the whole .gltf export folder.');
  return sortIntake(items).cad;
}

/** The part of a browser file-system entry this module reads. */
export interface EntryLike {
  isFile: boolean; isDirectory: boolean; name: string; fullPath: string;
  file?: (success: (file: File) => void, failure?: (error: unknown) => void) => void;
  createReader?: () => { readEntries: (success: (entries: EntryLike[]) => void, failure?: (error: unknown) => void) => void };
}

/** Read every file below dropped folders, keeping paths relative to what was dropped. */
export async function walkEntries(entries: EntryLike[]): Promise<IncomingFile[]> {
  const found: IncomingFile[] = [];
  let visited = 0;
  async function visit(entry: EntryLike): Promise<void> {
    if (++visited > MAX_FOLDER_ENTRIES) throw new IntakeError('This folder has too many files. Choose one log session or the robot export folder.');
    if (entry.isFile && entry.file) {
      const read = entry.file.bind(entry);
      const file = await new Promise<File>((resolve, reject) => read(resolve, reject));
      found.push({ file, path: entry.fullPath.replace(/^\/+/, '') || file.name });
    } else if (entry.isDirectory && entry.createReader) {
      const reader = entry.createReader();
      for (;;) {
        // Browsers return a directory in batches until an empty batch.
        const batch = await new Promise<EntryLike[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await visit(child);
      }
    }
  }
  for (const entry of entries) await visit(entry);
  return found;
}

/**
 * Collect a drop. Call it inside the drop event: browsers clear the dropped data once the
 * handler returns, so everything is read before the first await.
 */
export function collectDropped(transfer: DataTransfer): Promise<IncomingFile[]> {
  const files = fromList(transfer.files);
  const entries = Array.from(transfer.items, item => item.kind === 'file' ? item.webkitGetAsEntry() : null)
    .filter(entry => entry !== null);
  return entries.some(entry => entry.isDirectory) ? walkEntries(entries) : Promise.resolve(files);
}
