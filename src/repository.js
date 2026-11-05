const fs = require('node:fs');
const path = require('node:path');

async function scanRepository({ database, repositoryPath, attachmentsDirectory, importXmlFile }) {
  if (!repositoryPath || !fs.existsSync(repositoryPath)) return database.getRepositoryStatus();
  const entries = fs.readdirSync(repositoryPath, { withFileTypes: true })
    .sort((left, right) => Number(path.extname(left.name).toLowerCase() === '.pdf') -
      Number(path.extname(right.name).toLowerCase() === '.pdf'));
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.endsWith('.crdownload') || entry.name.startsWith('.')) continue;
    const filePath = path.join(repositoryPath, entry.name);
    const extension = path.extname(entry.name).toLowerCase();
    if (!['.xml', '.pdf'].includes(extension)) continue;
    let stat;
    try {
      stat = fs.statSync(filePath);
      const modifiedAt = stat.mtime.toISOString();
      if (database.isRepositoryFileProcessed(filePath, stat.size, modifiedAt)) continue;
      await new Promise(resolve => setTimeout(resolve, 100));
      const stable = fs.statSync(filePath);
      if (stable.size !== stat.size || stable.mtimeMs !== stat.mtimeMs) continue;
      if (extension === '.xml') {
        importXmlFile(filePath);
        database.markRepositoryFile(filePath, stable.size, modifiedAt, 'importado', 'XML de NF-e importado.');
      } else {
        const match = entry.name.match(/(?:NFe)?(\d{44})/i);
        if (!match) {
          database.markRepositoryFile(filePath, stable.size, modifiedAt, 'ignorado',
            'PDF sem chave de acesso no nome; renomeie o arquivo incluindo os 44 dígitos ou vincule-o manualmente à NF-e.');
          continue;
        }
        const invoice = database.listInvoices(match[1]).find(item => item.accessKey === match[1]);
        if (!invoice) {
          database.markRepositoryFile(filePath, stable.size, modifiedAt, 'aguardando',
            'Aguardando o XML da NF-e correspondente aparecer na pasta ou ser cadastrado no aplicativo.');
          continue;
        }
        const destination = path.join(attachmentsDirectory, `${match[1]}-${stable.size}-${stable.mtimeMs}.pdf`);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(filePath, destination);
        database.addAttachment(match[1], destination, entry.name);
        database.markRepositoryFile(filePath, stable.size, modifiedAt, 'importado',
          `PDF vinculado à NF-e ${invoice.invoiceNumber || match[1]}.`);
      }
    } catch (error) {
      try {
        stat = stat || fs.statSync(filePath);
        database.markRepositoryFile(filePath, stat.size, stat.mtime.toISOString(), 'erro', error.message);
      } catch (recordError) {
        console.error(`Falha ao registrar erro do repositório (${path.basename(filePath)}): ${recordError.message}`);
      }
    }
  }
  return database.getRepositoryStatus();
}

module.exports = { scanRepository };
