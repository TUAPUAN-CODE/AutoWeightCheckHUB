'use strict';

/**
 * sql-tls.js — ค่า TLS ของการเชื่อมต่อ SQL Server (ใช้ทั้ง AUTO_WEIGHT และ WGTCHR) — ACR-002
 *
 * ค่าเริ่มต้น: encrypt=true + trustServerCertificate=false = เข้ารหัสและตรวจใบรับรองของ server
 * (TLS 1.2 ขึ้นไป) — ถ้า SQL Server ยังไม่มีใบรับรองที่ออกโดย CA ที่เครื่องนี้ trust จะเชื่อมต่อไม่ได้
 * ให้ DBA ติดตั้งใบรับรองก่อน (ดู docs/SECURITY.md) ห้ามแก้ด้วย DB_TRUST_CERT=true ใน production
 */

const fs = require('fs');
const logger = require('./logger');

/**
 * @param {{ encrypt: boolean|'strict', trustServerCertificate: boolean, serverName: string, caFile: string }} tls
 * @param {string} label - ชื่อที่ใช้ใน log เช่น "DB" / "DB(WC)"
 * @returns {object} options ที่ใส่ใน config.options ของ mssql
 */
function sqlTlsOptions(tls, label) {
  const options = {
    encrypt: tls.encrypt,
    trustServerCertificate: tls.trustServerCertificate,
  };
  if (tls.serverName) options.serverName = tls.serverName;

  const secure = { minVersion: 'TLSv1.2' };
  if (tls.caFile) {
    try {
      secure.ca = fs.readFileSync(tls.caFile);
    } catch (err) {
      throw new Error(`${label}: อ่านไฟล์ CA (${tls.caFile}) ไม่ได้ — ${err.message}`);
    }
  }
  options.cryptoCredentialsDetails = secure;
  return options;
}

/** เตือนใน log ทุกครั้งที่ start ถ้าการเชื่อมต่อยังไม่เข้ารหัส/ไม่ตรวจใบรับรอง */
function warnIfInsecure(tls, label) {
  if (!tls.encrypt) {
    logger.warn(`${label}: การเชื่อมต่อ SQL Server ไม่ได้เข้ารหัส (DB_ENCRYPT=false) — ห้ามใช้ใน production (ARB ACR-002)`);
  } else if (tls.trustServerCertificate) {
    logger.warn(`${label}: เข้ารหัสแต่ไม่ตรวจใบรับรอง (DB_TRUST_CERT=true) — เสี่ยง MITM ห้ามใช้ใน production (ARB ACR-002)`);
  }
}

module.exports = { sqlTlsOptions, warnIfInsecure };
