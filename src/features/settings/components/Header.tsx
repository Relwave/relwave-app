export default function Header() {
  return (
    <header className="border-b border-border/30 bg-background">
      <div className="container mx-auto px-8 py-6">
        <div>
          <h2 className="scroll-m-20 pb-2 text-[21px] font-[540] tracking-[-0.35px] first:mt-0">
            Settings
          </h2>
          <p className="leading-5 not-first:mt-2">Customize your app appearance</p>
        </div>
      </div>
    </header>
  );
}
