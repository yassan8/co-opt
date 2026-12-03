param([Parameter(Mandatory)][string]$DocumentPath, [string]$PdfPath)

$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $DocumentPath).Path
if (-not $PdfPath) { $PdfPath = [IO.Path]::ChangeExtension($source, '.pdf') }
$destination = [IO.Path]::GetFullPath($PdfPath)
$word = New-Object -ComObject Word.Application
$word.Visible = $false
$word.DisplayAlerts = 0
$document = $null
try {
    $document = $word.Documents.Open($source)
    if (-not $document.Bookmarks.Exists('RevisionHistory') -or $document.TablesOfContents.Count -ne 1) {
        throw 'Expected the manual template with its Word table of contents and RevisionHistory bookmark.'
    }
    $toc = $document.TablesOfContents.Item(1)
    $toc.Update()
    $document.Repaginate()
    $toc.UpdatePageNumbers()
    $document.Repaginate()
    $firstHistoryPage = $document.Bookmarks.Item('RevisionHistory').Range.Information(3)
    if ($firstHistoryPage -lt 2) { throw 'Cannot determine the public page range.' }
    $document.Save()
    # wdExportFromTo = 3, wdExportDocumentContent = 0 (omit review markup).
    $document.ExportAsFixedFormat($destination, 17, $false, 0, 3, 1, ($firstHistoryPage - 1), 0, $true, $true, 1)
    Write-Output "Exported $($firstHistoryPage - 1) public pages."
} finally {
    if ($null -ne $document) { $document.Close(0) }
    $word.Quit()
}
