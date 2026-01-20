import { Uri } from 'vscode';
import { wxJsMapCache } from '../plugin/lib/ScriptFile';



/**
/**
 * create a new miniprogram component
 * 
 * my-component
 *   |- my-component.json
 *   |- my-component.wxml
 *   |- my-component.js
 *   |- my-component.wxss
 */
export async function changeMap(folderPath: Uri): Promise<void> {
  wxJsMapCache.set(folderPath.fsPath, '')
}
