const key = '35261012345678000199550010000000011000000010';
const xml = `<?xml version="1.0"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe><infNFe Id="NFe${key}" versao="4.00">
    <ide><nNF>1</nNF><dhEmi>2026-10-08T10:30:00-03:00</dhEmi></ide>
    <emit><CNPJ>12345678000199</CNPJ><xNome>Empresa Emitente</xNome></emit>
    <dest><CNPJ>99887766000155</CNPJ><xNome>Empresa Destinatária</xNome></dest>
    <det nItem="1"><prod><cProd>A1</cProd><xProd>Produto de teste</xProd><qCom>2.0000</qCom><uCom>UN</uCom><vProd>50.00</vProd></prod></det>
    <total><ICMSTot><vNF>50.00</vNF></ICMSTot></total>
    <cobr><dup><nDup>001</nDup><dVenc>2026-11-08</dVenc><vDup>50.00</vDup></dup></cobr>
    <pag><detPag><tPag>15</tPag><vPag>50.00</vPag></detPag></pag>
  </infNFe></NFe><protNFe><infProt><chNFe>${key}</chNFe></infProt></protNFe>
</nfeProc>`;

module.exports = { key, xml };
