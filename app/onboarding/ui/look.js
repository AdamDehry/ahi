/* Light, unless this computer was asked for dark. Read before the first paint, by every page of Setup. */
(function(){
  const html=document.documentElement,wear=look=>{html.dataset.look=look;document.querySelector('meta[name=theme-color]').content=look==='dark'?'#1a1a1d':'#fffbf1';};
  let look='light';try{if(localStorage.getItem('ahi-look')==='dark')look='dark';}catch{/* light */}
  wear(look);
  document.addEventListener('click',event=>{
    if(!event.target.closest('#look'))return;
    look=look==='dark'?'light':'dark';wear(look);try{localStorage.setItem('ahi-look',look);}catch{/* for this page only */}
  });
})();
