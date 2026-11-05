# Gestor de NF-e

Aplicativo desktop local para organizar notas fiscais eletrônicas em uma base cumulativa. O aplicativo não consulta a SEFAZ nem acessa portais: você baixa ou recebe os XMLs e os coloca numa pasta escolhida.

## Recursos

- Importação automática de arquivos XML de NF-e a partir de uma pasta monitorada a cada 10 segundos.
- Importação manual de um ou mais XMLs e cadastro manual de notas.
- Consulta da chave de acesso, emitente, destinatário, produtos, valores e parcelas/pagamentos.
- Aba de boletos e pagamentos ordenados por vencimento, com filtros e indicadores de itens pagos e pendentes.
- Filtros da tabela de pagamentos por status, busca de empresa/NF-e e período de vencimento, com opção para limpar as datas selecionadas.
- Filtro para selecionar a forma de pagamento na tabela; as opções acompanham as formas encontradas nos lançamentos.
- Inclusão de pagamentos por PDF: o extrator usa rótulos e relações entre campos para reconhecer boletos, DARF e guias com outros layouts, e oferece campos candidatos para revisão quando encontra um formato desconhecido. Formatos confirmados são lembrados localmente por uma assinatura dos rótulos, sem armazenar texto ou valores do documento; formatos ainda incertos continuam pedindo revisão para evitar importar dados errados. PDFs precisam conter texto selecionável; OCR de documentos digitalizados como imagem ainda não está disponível.
- Ação manual para marcar um pagamento como pago (registra a data atual) ou desfazer a marcação.
- Coluna “Boleto impresso” com confirmação manual por lançamento, persistida localmente e mantida ao reimportar a NF-e.
- Seleção “Pagar hoje” para boletos/duplicatas com subtotal e quantidade visíveis; a seleção fica salva localmente, é preservada ao reimportar a NF-e e sai automaticamente da soma quando o boleto é marcado como pago.
- Exclusão de boletos da lista, com confirmação; títulos DDA e boletos importados do XML ficam excluídos mesmo após novas importações, sem afetar outros meios de pagamento.
- Importação do relatório HTML “Boletos de Cobrança Registrados/DDA” do Bradesco; títulos já conciliados não são duplicados, títulos externos ficam como contas a pagar avulsas e correspondências ambíguas são sinalizadas para revisão.
- Quando o XML fornece parcelas de duplicata, o valor total de duplicata não é repetido como um pagamento pendente sem vencimento.
- Pagamentos sem vencimento no XML ficam identificados separadamente; o aplicativo não inventa datas nem os classifica como boletos pendentes.
- Associação automática de PDFs/DANFEs quando o nome contém a chave de acesso completa.
- Análises de valores mensais, fornecedores, formas de pagamento, produtos e boletos pendentes.
- Base cumulativa SQLite. A chave de acesso identifica cada nota e impede duplicidades.
- Backup local da base e dos anexos.

## Requisitos e execução

- Windows 10/11, Node.js e npm para executar em desenvolvimento.

```powershell
npm install
npm start
npm test
npm run dist
```

O instalador NSIS para Windows é criado em `dist`.

## Usar o repositório de XMLs

Na tela **Notas fiscais**, confira a pasta exibida no painel **Importação automática da pasta**. Por padrão, o aplicativo usa `NF-e Repositorio` dentro da pasta Downloads do Windows. Use **Escolher pasta** para selecionar outro local ou **Abrir pasta** para acessá-lo. O programa verifica a pasta periodicamente; também é possível usar **Importar agora** para iniciar uma verificação imediata.

Coloque nessa pasta os XMLs já baixados. Arquivos ainda incompletos, como downloads `.crdownload` do Chrome, são ignorados até que o download termine. O arquivo original permanece na pasta selecionada; uma cópia do XML é guardada nos dados do aplicativo. Notas repetidas são reconhecidas pela chave e não são duplicadas.

PDFs podem ser colocados na mesma pasta para associação automática. O nome precisa conter a chave de acesso de 44 dígitos, e a NF-e correspondente precisa estar na base. Um PDF que chegar antes do XML fica aguardando; depois, a próxima verificação tenta vinculá-lo. Também é possível anexar o PDF ao editar a nota.

Erros de leitura aparecem no painel da pasta. Corrija o XML ou tente novamente usando **Importar agora**; arquivos inválidos são informados e não são adicionados à base.

## Dados e backup

A base fica em `notas.sqlite` na pasta de dados local do aplicativo, e os XMLs/PDFs vinculados ficam em `anexos`. Os dados são cumulativos e permanecem no computador. Use **Exportar backup** para criar uma cópia com a base e os anexos. Feche o aplicativo antes de restaurar um backup.

As informações de pagamento presentes no XML podem incluir vencimentos de duplicatas, mas não comprovam quando um boleto foi pago. Datas de pagamento efetivo devem ser registradas manualmente na nota.
