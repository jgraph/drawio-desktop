// Title of an exported document (eg. of a PDF) for the file name that the app
// sends with the export, without its extensions, or null without a file name.
// Extensions can be in upper case, eg. Report.PDF as a typed output name.
// The name comes as it is, not URL encoded as in the request of the web app: a
// decoding threw for "100% plan.pdf", outside of the handlers that answer the
// export, and changed names such as "50%20off.pdf".
export function getExportTitle(filename)
{
	return (typeof filename === 'string' && filename != '') ?
		filename.replace(/\.pdf$/i, '').replace(/\.drawio$/i, '') : null;
}
