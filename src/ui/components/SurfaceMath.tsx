import {memo} from 'react';
import katex from 'katex';

// Standalone MathML uses the browser's math fonts and works offline in the WebView.
export default memo(function SurfaceMath({line}:{line:string}) {
  try {
    const html=katex.renderToString(line,{displayMode:true,output:'mathml',strict:'error',
      throwOnError:true,trust:false,maxExpand:1000});
    return <div className="sv-math" dangerouslySetInnerHTML={{__html:html}}/>;
  }catch{
    return <code>{line}</code>;
  }
});
