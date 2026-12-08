// 题库导入（I-25）：把内置题目集导入指定数据库，幂等（按题面去重）。
// 用法：node scripts/import-question-bank.mjs [数据库路径]（默认 data/homework.sqlite）
import { openDb } from '../src/db.mjs';
import { importQuestionBank } from '../src/question-bank.mjs';

const path = process.argv[2] ?? 'data/homework.sqlite';
const db = openDb(path);
const { added, total } = importQuestionBank(db);
console.log(`导入完成：新增 ${added} 道，题库共 ${total} 道（数据库 ${path}）`);
