import { getFileContent, match, getPositionFromIndex, getRoot } from './helper'
import * as path from 'path'
import * as fs from 'fs'
import { Location, Uri, Position, Range, window, workspace } from 'vscode'

interface PropInfo {
  loc: Location
  name: string
  detail: string
}
/**
 * js/ts 文件映射缓存
 */
export const wxJsMapCache = new Map<string, string>()
/**
 * 结果缓存
 */
const resultCache = new Map<string, { version: number; data: PropInfo[] }>()

/**
 * 保留字段,
 * 用于无限制匹配式函数过滤
 * `if(x){}` 等满足函数正
 */
const reservedWords = ['if', 'switch', 'catch', 'while', 'for', 'constructor']

function parseScriptFile(file: string, type: string, prop: string) {
  const content = getFileContent(file)
  const locs: PropInfo[] = []

  let reg: RegExp | null = null
  /**
   * 空白符正则
   */
  const s = '\\s*'

  if (type === 'prop') {
    reg = new RegExp(`^${s}` + prop + `${s}:`, 'gm')
  } else if (type === 'method') {
    // prop: () => {}
    // prop: function() {}
    // prop: function xxx() {}
    // prop: (e:{}) => {}
    // reg = new RegExp(`^${s}` + prop + `(${s}:${b}${s}=>|${s}:${s}function|${s}${b}${s}\\{)`, 'gm')

    /**
     * 函数参数表正则
     * 允许参数跨行
     * - 无参数`()`
     * - 有参数`( e )`
     * - 有参类型`( e?:{}= )`
     * - 参数跨行
     * ```ts
     *  (
     *    e: event
     *  )
     * ```
     * ```js
     * /\(\s*(?:[\w\d_$]+(?:[,=:?][\s\S]*?)?)?\)/
     * ```
     */
    const param = `\\(${s}(?:[\\w\\d_$]+(?:[,=:?][\\s\\S]*?)?)?\\)`
    const async = `(?:async\\s+)?`
    /**
     * 返回值正则
     * `:type `
     */
    const returnType = `(?::[\\s\\S]*?)?`
    /**
     * 方法定义正则
     * - 普通方法`prop(...){`
     * - 返回值方法`prop(...): void {`
     * - 异步方法`async prop(...){`
     */
    const methodReg = `${async}(${prop})${s}${param}${s}${returnType}\\{`
    /**
     * 属性式函数定义 正则
     * - 箭头函数`prop: (...) =>`
     * - 异步箭头函数`prop: async (...) =>`
     * - 普通函数声明`prop: function...`
     * - 异步函数声明`prop: async function...`
     */
    const propFuncReg = `(${prop})${s}:${s}${async}(?:${param}${s}${returnType}=>|function\\W)`
    /**
     * 直接认为如下格式的是函数进行模糊匹配
     * - 对象申明 func : throttle(() => {})
     */
    const fuzzyMatchReg = `${prop}${s}:`
    reg = new RegExp(`^${s}(${methodReg}|${propFuncReg}|${fuzzyMatchReg})`, 'gm')
  }

  if (!reg) return locs

  match(content, reg)
    .filter(mat => {
      const property = mat[2] || mat[3]
      // 精确匹配或者不是关键字
      return property === prop || !reservedWords.includes(property)
    })
    .forEach(mat => {
      const property = mat[2] || mat[3] || prop
      const pos = getPositionFromIndex(content, mat.index + mat[0].indexOf(property))
      const endPos = new Position(pos.line, pos.character + property.length)
      locs.push({
        loc: new Location(Uri.file(file), new Range(pos, endPos)),
        name: property,
        detail: mat[1] || mat[0],
      })
    })

  /**
   * 没有匹配到任何有效的定义就直接字符搜索
   * 取第一个作为返回
   */
  if (locs.length === 0 && content && content.indexOf(prop) !== -1) {
    const pos = getPositionFromIndex(content, content.indexOf(prop))
    const endPos = new Position(pos.line, pos.character + prop.length)
    locs.push({
      loc: new Location(Uri.file(file), new Range(pos, endPos)),
      name: prop,
      detail: prop,
    })
  }

  return locs
}

/**
 * 解析文件映射关系
 * @param wxmlFile
 */
function getScriptFile(wxmlFile: string): string | undefined {
  if (wxJsMapCache.has(wxmlFile)) {
    return wxJsMapCache.get(wxmlFile)
  }
  const dir = path.dirname(wxmlFile)
  const base = path.basename(wxmlFile, path.extname(wxmlFile))

  const exts = ['ts', 'js'] // 先ts 再js 防止读取编译后的
  for (const ext of exts) {
    const file = path.join(dir, base + '.' + ext)
    if (fs.existsSync(file)) {
      wxJsMapCache.set(wxmlFile, file)
      return file
    }
  }
  return undefined
}

/**
 * 获取文件版本信息,
 * 编辑器 和 文件系统
 * 只能用===判断
 * @param file
 */function getVersion(file: string): number {
  const editor = window.visibleTextEditors.find(e => e.document.fileName === file)
  if (editor) {
    return editor.document.version
  } else {
    return fs.statSync(file).mtimeMs
  }
}

/**
 * 搜索包含指定属性的文件
 * @param rootDir 根目录
 * @param prop 属性名
 * @returns 包含属性的文件列表
 */
function searchFilesWithProp(rootDir: string, prop: string): string[] {
  const files: string[] = []
  const exts = ['.ts', '.js']
  
  function traverse(dir: string) {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        // 跳过 node_modules 和 .git 等目录
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') {
          continue
        }
        traverse(fullPath)
      } else if (exts.includes(path.extname(entry.name))) {
        try {
          const content = fs.readFileSync(fullPath, 'utf8')
          if (content.includes(prop)) {
            files.push(fullPath)
          }
        } catch (e) {
          // 忽略无法读取的文件
        }
      }
    }
  }
  
  try {
    traverse(rootDir)
  } catch (e) {
    // 忽略遍历错误
  }
  
  return files
}
/**
 * 提取脚本文件中的定义
 * @param wxmlFile
 * @param type
 * @param prop
 */
export async function getProp(wxmlFile: string, type: string, prop: string): Promise<PropInfo[]> {
  let scriptFile = getScriptFile(wxmlFile)
  
  if (!scriptFile) {
    // 尝试从 wxml 文件创建 TextDocument 对象以获取根目录
    const doc = await workspace.openTextDocument(Uri.file(wxmlFile))
    const rootDir = getRoot(doc)
    
    if (rootDir) {
      // 搜索包含 prop 的文件
      const files = searchFilesWithProp(rootDir, prop)
      
      if (files.length > 0) {
        // 显示文件选择窗口
        const selectedFile = await window.showQuickPick(
          files.map(file => ({
            label: path.basename(file),
            description: path.relative(rootDir, file),
            path: file
          })),
          {
            title: `选择包含 "${prop}" 的文件`,
            placeHolder: '请选择一个文件'
          }
        )
        
        if (selectedFile) {
          scriptFile = selectedFile.path
          // 缓存选择结果
          wxJsMapCache.set(wxmlFile, scriptFile)
        } else {
          return []
        }
      } else {
        return []
      }
    } else {
      return []
    }
  }

  const key = `${scriptFile}?${type}&${prop}`
  const cache = resultCache.get(key)
  const version = getVersion(scriptFile)
  if (cache && cache.version === version) {
    return cache.data
  }
  const result = parseScriptFile(scriptFile, type, prop)
  if (result && result.length > 0) {
    resultCache.set(key, { version, data: result })
  }
  return result
}
